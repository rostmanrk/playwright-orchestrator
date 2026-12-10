---
description: "The first signal stops gracefully and forwards SIGINT to Playwright; a second signal exits at once."
---

# 0008. Graceful SIGINT, exit on the second signal

Status: Accepted

Date: 2026-10-30

## Context

CI systems and users stop a shard with SIGINT (Ctrl+C), SIGTERM (a cancelled job) or SIGHUP (a closed terminal). Until commit 8d71c57 the first signal exited the process at once. Its message lists the damage: the Playwright children kept running, the claimed tests stayed marked as ongoing, and the shard was never finished.

Playwright reacts to signals in two different ways, and the runner depends on both:

- On SIGINT it stops gracefully: it reports the running tests as interrupted and writes its reports.
- On SIGTERM it dies, with no interrupted results and no reports.

A signal sent to the orchestrator is therefore not enough. The orchestrator has to stop Playwright in the right way.

## Decision

[register-on-exit.ts](../../packages/core/src/helpers/register-on-exit.ts) handles `SIGINT`, `SIGHUP` and `SIGTERM` with a two-step rule:

- The first signal runs the interrupt handlers registered with `registerOnInterrupt`, sets `process.exitCode` to `128 + signal number` (130 for SIGINT, 143 for SIGTERM) and returns. The process is not exited, so the work in progress can end.
- A second signal, or any signal while no interrupt handler is registered, runs the exit callbacks (temporary file cleanup) and calls `process.exit` with the same `128 + n` code.

In `runTests` the handler is registered only around the batch loop (`runTestsUntilAvailable`). It prints that the signal was received and that sending it again exits immediately, then aborts an `AbortController`. The abort has two effects:

- `claimNextBatch` stops claiming, as described in [0007](0007-claim-batch-only-when-worker-free.md).
- [PlaywrightCli.run](../../packages/core/src/helpers/playwright-cli.ts) sends SIGINT to each running Playwright process, whatever signal the orchestrator received. This is why Playwright stops gracefully even when the orchestrator got SIGTERM.

The running batches then end normally. Their interrupted tests are reported as not ok ([test-result-reporter.ts](../../packages/core/src/playwright-tools/test-result-reporter.ts) uses `result.status !== 'interrupted' && test.ok()`, because `test.ok()` is `true` for interrupted tests), are saved as failed so a repeat run queues them ([0003](0003-status-from-every-childs-last-result.md)), and teardown and `finishShard` run.

With `--fail-on-test-failure`, [run.ts](../../packages/core/src/commands/run.ts) sets the exit code with `process.exitCode ??= 1`, so the signal's exit code is kept when the run was interrupted.

## Consequences

- A stopped shard leaves a consistent run: results saved, shard finished, teardown done. The remaining queue is still available to other shards and to a repeat run.
- The graceful stop takes as long as Playwright takes to wind down. A stuck test delays the exit until the user sends the signal again. Many CI systems follow SIGTERM with SIGKILL after a grace period, which cuts the graceful stop short. In that case [0006](0006-claims-and-heartbeat-dead-shard-detection.md) recovers the tests.
- The exit code is the conventional `128 + n`, so CI sees the run as interrupted and not as failed tests.
- The handler is registered just before the shard environment starts and stays registered until the process exits. A first signal during setup or teardown lets them finish and `finishShard` complete; setup is not cut short, so after a first signal during a slow setup the shard waits for it, and no batch is claimed. A signal before that (while `startShard` runs) has no interrupt handler and exits at once, running only the exit callbacks.
- Interrupt behaviour is covered by [interrupt.test.ts](../../tests/integration/interrupt.test.ts).
- See the signals section of [shard-lifecycle.md](../architecture/shard-lifecycle.md).
