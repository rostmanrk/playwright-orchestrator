---
description: "Claims record the shard that took a test, and heartbeats let other shards detect a dead shard and take its work back."
---

# 0006. Claims and heartbeat for dead shard detection

Status: Accepted

Date: 2026-11-25

## Context

A shard removes a test from the queue when it claims it and saves a result when the batch's Playwright process exits ([0003](0003-status-from-every-childs-last-result.md)). If the shard is killed in between (SIGKILL, an out-of-memory kill, a lost CI runner), the test has no result and is not in the queue. Commit 438a5ae describes where it ends up: off the queue in redis, dynamo-db and file, and stuck as ongoing in pg, mysql and mongo. A repeat run only queued failed tests, so these tests were never run again.

A repeat run must be able to tell whether the shard that claimed a test is still running it or is dead. Taking back a test from a live shard would run it twice.

## Decision

Every claim records the claiming shard in `meta.shardId` of the stored test. A test stays claimed until its result is saved, which clears the claim. Each adapter implements this in its own way ([adapters.md](../architecture/adapters.md)).

Every shard has an `aliveUntil` time:

- `startShard` sets it to `now + --heartbeat-timeout` (default 60 s).
- While the shard runs, `startHeartbeat` in [test-runner.ts](../../packages/core/src/runner/test-runner.ts) calls `ShardHandler.heartbeat()` every `--heartbeat-interval` (default 15 s), which moves it forward ([claim.ts](../../packages/core/src/helpers/claim.ts)).

`getDeadShardIds` returns the shards whose claimed tests a repeat run queues again: the shards whose `aliveUntil` has passed, plus the current shard. The current shard has only just started, so a test claimed under its ID comes from an earlier process with the same ID, for example a CI job retry with a fixed `--shard-id`.

Choices that look arbitrary and are not:

- The interval must be at most half of the timeout ([run.ts](../../packages/core/src/commands/run.ts)), so one late heartbeat does not expire the claims of a live shard.
- The `finished` time is not used. CI reuses shard IDs, so a shard that finished the first run may be the shard that is running the repeat run.
- A failed heartbeat only prints a warning. The next one may succeed, and the shard stays alive until `aliveUntil` passes.
- The next heartbeat is scheduled when the previous one finishes, so two never overlap, and the stop function waits for one in flight before `finishShard`.

## Alternatives considered

- A per-claim deadline. Commit 438a5ae gave each claim a deadline, replaced by a batch deadline (start plus the sum of the tests' budgets plus a margin) once the batch was built. Commit 0723281 replaced it, because the deadline was a worst-case estimate (timeouts, retries, repeats and a minute), so the tests of a dead shard were re-queued long after it died. It also required storing project retries and writing a deadline for each batch, which the heartbeat made unnecessary.

## Consequences

- Recovery time is bounded by `--heartbeat-timeout` and not by the tests' timeouts. A killed shard's tests wait until its `aliveUntil` has passed, so a repeat run that starts sooner does not take them back. This is the trade-off, and raising the timeout makes false positives less likely and recovery slower.
- A shard that is only paused for longer than the timeout (a stopped VM, a long stall) is treated as dead, and its tests can run twice.
- Heartbeat writes are extra storage traffic from every shard. The redis adapter keeps `aliveUntil` in its own hash so a heartbeat does not rewrite the shard JSON ([0010](0010-redis-lua-raw-strings-and-keys.md)).
- Shards need clocks that agree, since `aliveUntil` is a timestamp written by one machine and compared on another.
- The repeat-run rules (which tests go back on the queue) are written in each adapter's storage dialect, so each can requeue in the same atomic step as the status change where its backend allows it. The repeat-run cases of the contract suite ([repeat-run.ts](../../tests/utils/storage-contract/repeat-run.ts)) keep the adapters in step. mongo and dynamo-db requeue after the status change, which can cost a repeat run parallelism but loses no tests ([shard-lifecycle.md](../architecture/shard-lifecycle.md)).
- Every adapter must record the claim with the test and clear it when saving the result. The file adapter's version is in [0009](0009-file-adapter-locking-and-atomic-writes.md).
- See [shard-lifecycle.md](../architecture/shard-lifecycle.md).
