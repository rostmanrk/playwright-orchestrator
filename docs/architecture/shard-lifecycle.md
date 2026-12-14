---
description: 'How a shard registers, sends heartbeats, claims work, recovers work from dead shards, repeats runs and stops on signals.'
---

# Shard lifecycle

A shard is one `run` process. This page covers how it registers, proves it is alive, claims work, recovers work from dead shards, and stops. The entry point is `TestRunner.runTests` in [test-runner.ts](../../packages/core/src/runner/test-runner.ts). The storage side is the `ShardHandler` interface in [shard-handler.ts](../../packages/core/src/adapters/shard-handler.ts).

## Shard record

`startShard` records the shard in the run: `{ shardId, started, finished?, aliveUntil? }` ([TestShard](../../packages/core/src/types/adapters.ts)). The shard ID is `--shard-id` or a random UUID. [run.ts](../../packages/core/src/commands/run.ts) accepts only letters, digits, hyphens and underscores in `--shard-id`.

If a shard with the same ID already exists, it keeps its record and only `aliveUntil` is refreshed. This happens when CI retries a job with a fixed shard ID.

`finishShard` sets the shard's `finished` time (the first time only) and sets the run status to finished. It sets the status every time, also for a shard ID that finished before, so a CI retry that reuses the ID still lets the next shard start a repeat run.

## Heartbeat

`aliveUntil` is `now + heartbeatTimeout`, written by `startShard` and then by each heartbeat ([claim.ts](../../packages/core/src/helpers/claim.ts)).

| Option                 | Default | Rule                                                       |
| ---------------------- | ------- | ---------------------------------------------------------- |
| `--heartbeat-interval` | 15 s    | Positive whole number of seconds, at most half the timeout |
| `--heartbeat-timeout`  | 60 s    | Positive whole number of seconds                           |

[run.ts](../../packages/core/src/commands/run.ts) `parseSeconds` rejects anything else. The "at most half" rule means one late heartbeat does not expire the claims of a live shard.

`startHeartbeat` in [heartbeat.ts](../../packages/core/src/runner/heartbeat.ts):

- Schedules the next heartbeat only after the previous one finished, so two heartbeats never overlap.
- A failed heartbeat prints a warning and nothing else. The shard stays alive until `aliveUntil` passes, and the next heartbeat may succeed.
- The stop function clears the timer and waits for a heartbeat that is in flight, so `finishShard` is not racing a write.

## Claims

Claiming a test removes it from the pending queue and records the claiming shard in `meta.shardId` on the stored item. The test stays recorded as claimed until its result is saved, and saving the result clears the claim. Every adapter does this in its own way, described in [adapters.md](adapters.md). The point is that an interrupted shard leaves behind a list of tests that were claimed and have no result.

## Dead shards and repeat runs

`getDeadShardIds` in [claim.ts](../../packages/core/src/helpers/claim.ts) returns the shards whose claims may be taken back:

- Every shard whose `aliveUntil` is in the past (a shard with no `aliveUntil` counts as expired).
- The current shard. It has only just started, so a test claimed under its ID comes from an earlier process with the same ID, for example a CI retry.

The `finished` time is not used. CI reuses shard IDs, so a shard that finished the first run may be the one running the repeat run.

When `startShard` finds the run finished, it starts a **repeat run**. Exactly one shard performs the transition: every adapter changes the status atomically (a row lock, a conditional update, a compare-and-set script or a lock file). The repeat run puts three groups of tests back on the queue:

1. Tests whose last result is failed, including results saved after the run finished by a shard that was still running.
2. Tests claimed by a dead shard that have no result (abandoned claims).
3. Tests that were never claimed, for example because the first run was interrupted.

The queued tests are handed out longest EMA first, as in the first run, whatever order their results were saved in. It also resets the remaining counters to the new queue. The run's status becomes `RepeatRun`.

file, pg, mysql and redis requeue the tests in the same atomic step as the status change. mongo and dynamo-db change the status first and requeue afterwards, because mongo has no transactions without a replica set and a dynamo-db transaction holds at most 100 items. A shard that starts in between finds the queue empty or partial and finishes early, so the repeat run has less parallelism; a crash in between leaves the tests failed or claimed for the next repeat run. No test is lost. The reasons and the timeout trade-off: [ADR 0006](../decisions/0006-claims-and-heartbeat-dead-shard-detection.md).

## Claiming batches

The batch loop in `runBatches` ([batch-loop.ts](../../packages/core/src/runner/batch-loop.ts)) is:

```
while true:
    while queue not empty and running batches < workers:
        claim next batch, start it
    if nothing is running: break
    wait for any running batch to finish
```

- A batch is claimed only when a worker slot is free. A claimed batch that waits for a slot cannot be taken by another shard with an idle slot. See [ADR 0007](../decisions/0007-claim-batch-only-when-worker-free.md).
- `workers` is the Playwright `workers` value from the config.
- When claiming throws, or a batch fails, the error is stored and no new batch is claimed. Batches that are already running are allowed to finish, because their tests are off the queue and would be lost unless their results are saved.
- After the loop the first error is thrown, and the others are logged as `Batch failed: ...`.
- If a batch's test-list file cannot be written, or Playwright cannot be started (`PlaywrightCli.run` rejects), [BatchProcess](../../packages/core/src/runner/batch-process.ts) saves every test of the batch as failed, with no exit code. `BatchProcess.run` never rejects: it returns the saved outcomes with the error, also when a result cannot be saved. When the batch outcome cannot be built (a test names a project the run config lacks), Playwright is not started, nothing is saved and the tests stay claimed until a repeat run queues them again. The runner keeps the outcomes for the summary, then throws the error into the batch loop.

## Setup and teardown

The shard is finished and teardown runs even when setup fails part way:

- `runTests` calls `finishShard` in a `finally`, after the heartbeat is stopped and the summary is printed.
- [ShardEnvironment](../../packages/core/src/runner/shard-environment.ts) runs the batch loop inside the shard environment. Each part of it (browser servers, web servers, the temporary config, global setup, setup projects) starts with a stop that is safe in any state: before the part is ready, after it failed part way, or after it started. The environment keeps each stop from the moment it starts the part and runs them in reverse: teardown projects (also after a setup project failed), global teardown (also after global setup failed part way), the temporary config, web servers, browsers. A part that never started has nothing to stop, so teardown projects don't run when global setup fails, as in Playwright. When a browser fails to launch, the error is thrown without waiting for the web servers, which are stopped while starting. When a web server fails, stopping the browsers waits for those still launching.
- Every teardown step runs even when another fails. A setup or batch-loop error is thrown and teardown errors are only reported; otherwise the first teardown error is thrown.

A version mismatch between the CLI and the run returns before the heartbeat starts and before `finishShard`. See [ADR 0013](../decisions/0013-runs-resumable-only-by-same-version.md).

## Signals

[register-on-exit.ts](../../packages/core/src/helpers/register-on-exit.ts) handles `SIGINT`, `SIGTERM` and `SIGHUP`:

- The first signal, when an interrupt handler is registered, sets the exit code to `128 + signal number` and calls the handlers. The runner's handler warns and aborts an `AbortController`. No new batch is claimed after that. The handler is registered just before the shard environment starts and stays registered until the process exits, so a first signal during setup or teardown lets them finish and `finishShard` complete. The runner gets `registerOnInterrupt` injected as `OnInterrupt`, bound in [run.ts](../../packages/core/src/commands/run.ts), so [test-runner.test.ts](../../tests/unit/test-runner.test.ts) can send it a signal.
- [playwright-cli.ts](../../packages/core/src/helpers/playwright-cli.ts) listens to that abort signal and sends `SIGINT` to its Playwright process. Playwright stops gracefully on `SIGINT`: it reports running tests as interrupted and writes its reports. `SIGTERM` would kill it without that. A process started after the abort resolves at once with no exit code, so its tests are saved as failed.
- A second signal, or any signal while no interrupt handler is registered (for example while `startShard` runs), runs the exit callbacks (temporary file cleanup) and exits at once with `128 + signal number`.
- When `--fail-on-test-failure` is set and the run failed, [run.ts](../../packages/core/src/commands/run.ts) sets the exit code to 1 only if it is not already set, so the signal's exit code is kept.

The interrupted tests are saved as failed, and a repeat run queues them. Reasons: [ADR 0008](../decisions/0008-graceful-sigint-two-signal-exit.md).
