---
description: "The default auto batch mode sizes each batch from the remaining test count and remaining time."
---

# 0016. Auto batch mode

Status: Accepted

Date: 2026-05-14

## Context

A batch is the set of tests one Playwright process runs. Starting a process has a fixed cost, so many short tests are cheaper in one process than in one process each. Large batches have a cost too: the tests of a batch are off the queue for as long as it runs, and large batches near the end of a run make the shards finish at different times.

The first batch modes were `off` (one test), `count` (a fixed number of tests) and `time` (a fixed predicted duration), and the user had to pick `--batch-target` for them. A fixed target does not change as the run progresses. The README of commit ff80ed0 describes the goal of `auto`: it sizes batches from the remaining work and needs no configuration, so it became the default `--batch-mode`.

## Decision

The `auto` policy in [BatchClaimer](../../packages/core/src/batch/batch-claimer.ts) sizes each batch from two counters that every adapter keeps in the run config: `remainingCount` (tests still in the queue) and `remainingTime` (the sum of their `ema`). It began as the `SmartBatchHandler` class (commit e50fc40), was renamed `AutoBatchHandler` with the mode in ff80ed0, and later became a policy function of the batch claimer.

For each batch the policy:

1. Reads the counters once, with `getRemainingCounters`, before it claims anything (commit 8f4b219). Earlier versions read them before every test they added.
2. Claims the first test with no checks.
3. After each claim, subtracts its own claims from the values it read: `remainingCount = counters.remainingCount - batch.length` and `remainingTime = counters.remainingTime - accumulated`, where `accumulated` is the sum of `ema` of the batch so far.
4. Stops when `remainingCount <= 0`, or when `accumulated >= remainingTime / sqrt(remainingCount)` (the time budget), or when `batch.length >= ceil(sqrt(remainingCount))` (the count cap).
5. Also stops when the queue is empty. With `--grouping project` later claims are limited to the project of the first test of the batch.

So with N tests and a total time T remaining, a batch holds at most about `sqrt(N)` tests and about `T / sqrt(N)` of predicted time. At the start of a run this gives large batches. As the queue drains both limits shrink, down to a single test at the end, which makes the shards finish at similar times. The [user guide](../guide/batching-and-grouping.md#batching) states this as "whichever is hit first ends the batch".

Every adapter keeps the counters:

- A claim decrements `remainingCount` by 1 and `remainingTime` by the claimed test's `ema`. The commits `feat(<adapter>): add remainingCount/remainingTime counters` do this for file, pg, mysql, mongo, dynamo-db and redis.
- `create` initialises them from the queue, and the `Finished` to `RepeatRun` transition resets them to the tests that were queued again ([0010](0010-redis-lua-raw-strings-and-keys.md) covers the Redis form).
- `getRemainingCounters` clamps both values at zero.

## Alternatives considered

- `count` and `time` modes with a fixed `--batch-target`. They stay available, and `auto` became the default.
- Reading the counters before every claim, as the first version did. Commit 8f4b219 replaced it: the counters drop when a test is claimed, so reading once per batch and subtracting the batch's own claims locally gives the same result without a storage read for each test.

## Consequences

- The sizes depend on the `ema` values in the queue. They include the failure weight ([0001](0001-ema-longest-first-with-failure-weight.md)) and the estimates for tests with no history ([0002](0002-estimate-new-tests-from-medians.md)), which is the reason commit 80a6e6b replaced the timeout fallback: a few new tests at their timeout inflated `remainingTime`.
- The counters are an estimate. Other shards claim while a batch is built, and the policy does not see those claims until its next batch.
- Every new adapter must implement the counters, and an adapter that gets them wrong gives wrong batch sizes and no error.
- The formula is not configurable. A user who wants different sizes uses `count` or `time`.
- Tests: [batch-claimer.test.ts](../../tests/unit/batch-claimer.test.ts). The description of the modes is in [scheduling.md](../architecture/scheduling.md).
