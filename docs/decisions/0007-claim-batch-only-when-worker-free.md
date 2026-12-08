---
description: "A batch is claimed only while fewer batches run than workers. After an error or interrupt, claiming stops and running batches finish."
---

# 0007. Claim a batch only when a worker is free

Status: Accepted

Date: 2026-12-06

## Context

A shard runs up to `config.workers` Playwright processes at the same time, one for each batch. The loop in `runBatches` in [batch-loop.ts](../../packages/core/src/runner/batch-loop.ts) decides when to ask [BatchClaimer](../../packages/core/src/batch/batch-claimer.ts) for the next batch. Claiming a batch removes its tests from the shared queue ([0006](0006-claims-and-heartbeat-dead-shard-detection.md)).

Three problems were found in this loop, each fixed by its own commit:

- A batch claimed while every worker was busy stayed off the queue until a slot opened. Near the end of a run another shard with an idle worker could not take it (commit cad79e7).
- A rejected batch used to break out of `runBatches` while other batches were still running. Their tests were already off the queue and their results were never saved, so they were missing from reports and a repeat run did not pick them up (commit f81009d).
- Setup ran outside `try/finally`. A failing browser launch, web server or global setup skipped `finishShard`, and a failing setup step skipped the teardown of what global setup had already done (commit bce5b61).

## Decision

The loop claims in this way:

- A new batch is claimed only while `runningBatches.size < config.workers`. The loop waits for one running batch to settle (`Promise.race`) before it claims again, so a claimed batch always starts at once.
- After an error (a rejected batch or a failure while claiming), no new batch is claimed. The batches that are already running are allowed to finish, because their tests are already off the queue and are lost unless their results are saved. When all have finished, the first error is thrown and the others are reported as `Batch failed: ...`.
- An interrupt stops claiming in the same way, see [0008](0008-graceful-sigint-two-signal-exit.md).
- `runTests` starts the heartbeat before setup and finishes the shard in a `finally` block, so the shard is finished when setup, a batch or teardown throws. Teardown runs whenever global setup was started, even when setup failed part way, to undo what it did. This matches what Playwright does.

## Consequences

- No batch waits in the shard's memory while it holds tests other shards could run. Work is spread by demand: a shard with a free worker pulls, and a shard without one does not.
- After a failure the shard still reaches `finishShard` and the report contains every claimed test. The cost is that a failed shard keeps running its other batches to the end before it exits.
- The claim happens one batch at a time, in order, inside the loop. The batch claimer issues several `claimNextTest` calls for one batch ([0016](0016-auto-batch-mode.md)), and these are not parallel.
- The loop is covered by [batch-loop.test.ts](../../tests/unit/batch-loop.test.ts). Any change to it has to keep the two rules above: claim only with a free slot, and wait for running batches after an error.
- The flow is described in [shard-lifecycle.md](../architecture/shard-lifecycle.md).
