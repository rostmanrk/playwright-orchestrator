---
description: "How create orders the queue by EMA with failure weighting, how new tests are estimated, and how run claims batches."
---

# Scheduling

Scheduling happens in two places. `create` sorts the queue ([BaseTestRunCreator](../../packages/core/src/adapters/base-test-run-creator.ts)). `run` then claims tests from the front of the queue, one at a time or in batches ([batch handlers](../../packages/core/src/batch)). For the user-facing description see the guide pages on [EMA scheduling](../guide/how-it-works.md#ema-scheduling) and [batching and grouping](../guide/batching-and-grouping.md).

## EMA

`calculateEMA` in [result-recording.ts](../../packages/core/src/adapters/result-recording.ts) is called every time a test result is saved:

```
k   = 2 / (window + 1)
EMA = current * k + previous_ema * (1 - k)
```

`window` is `--history-window` (default 10), `current` is the duration of the test in this run. When the stored EMA is `0` (a test with no history) the new EMA is just `current`.

The same window limits how many results are kept per test, and it is the divisor in the failure adjustment below.

## Failure weight

[BaseTestRunCreator](../../packages/core/src/adapters/base-test-run-creator.ts) computes the value each test is sorted by:

```
value = ema                                      (or the estimate, see below)
if failure_count > 0:
    value = value * (failure_count / history_window + 1)
```

`failure_count` is the number of failed results among the stored history. The tests are sorted by `value`, longest first. Starting long and flaky tests early keeps the end of the run made of short tests, which balances the shards. See [ADR 0001](../decisions/0001-ema-longest-first-with-failure-weight.md).

The stored `ema` on the queued `TestItem` is the sorted value, so the failure weight is also part of every duration the batch handlers and the remaining-time counter use.

`order` is 1 for the first test to claim. The file adapter sets `reverseSortOrder`: it keeps the queue array in ascending value order and pops from the end, so the longest test is still claimed first. This is invisible to the runner.

## Tests with no history

A test with no EMA is estimated from the tests that do have one ([createNewTestEstimator](../../packages/core/src/adapters/base-test-run-creator.ts)). The estimate is the first that applies:

1. The median EMA of the other tests in the same file.
2. The median EMA of the tests in the same projects. A test with several projects pools the tests of all of them, and the medians are cached by the test's project list.
3. The test's timeout, when nothing else is known.

Rules:

- Serial groups are left out of the medians. Their EMA covers all their tests, so it would inflate the estimate for a single test.
- A new serial group is estimated as the median times its number of tests.
- An estimate never exceeds the test's timeout.
- Each median is computed once per `create`, not once per test.

Why medians and not the timeout: [ADR 0002](../decisions/0002-estimate-new-tests-from-medians.md).

## Batch modes

A batch is the set of tests one Playwright process runs. The mode is `--batch-mode` on `create` and is stored in the run config. [run.ts](../../packages/core/src/commands/run.ts) binds one handler for each `BatchMode`. A handler returns `undefined` when the queue is empty.

| Mode    | Handler                                                                   | Batch size                                                      |
| ------- | ------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `off`   | [SequentialBatcher](../../packages/core/src/batch/sequential-batcher.ts)  | One test                                                        |
| `count` | [CountBatchHandler](../../packages/core/src/batch/count-batch-handler.ts) | Up to `--batch-target` tests                                    |
| `time`  | [TimeBatchHandler](../../packages/core/src/batch/time-batch-handler.ts)   | Tests until the predicted time reaches `--batch-target` seconds |
| `auto`  | [AutoBatchHandler](../../packages/core/src/batch/auto-batch-handler.ts)   | Computed from the remaining work, see below. Default            |

`create` requires `--batch-target` for `count` and `time`.

### `time`

The budget starts at `batchTarget * 1000` milliseconds and the threshold is 10% of it. The handler claims a test, subtracts its `ema` from the budget, and continues while `budget + threshold` is greater than the `ema` of the test it just claimed. The first test is always claimed. A batch can overshoot the target by about the threshold, and a test longer than the whole budget still runs alone.

### `auto` (smart batching)

The handler reads the remaining counters (`remainingCount`, `remainingTime`) once, before it claims anything. While it builds the batch it does not read them again, it subtracts its own claims from the values it read:

```
remainingCount = counters.remainingCount - batch.length
remainingTime  = counters.remainingTime  - accumulated      (accumulated = sum of ema in this batch)

stop if remainingCount <= 0
budget = remainingTime / sqrt(remainingCount)
cap    = ceil(sqrt(remainingCount))
stop if accumulated >= budget  or  batch.length >= cap
```

The first test is claimed without these checks. After each claim the checks run before the next one. So a batch holds at most `ceil(sqrt(remaining))` tests and stops once its predicted time reaches `remainingTime / sqrt(remaining)`. Batches are large at the start, when much work remains, and shrink to single tests at the end of the run, which keeps shards finishing at similar times. Claims made by other shards while the batch is built are not counted until the next batch. See [ADR 0016](../decisions/0016-auto-batch-mode.md).

The counters are stored in the run config (`remainingCount`, `remainingTime`) and each adapter decrements them when it claims a test. A repeat run resets them to the requeued tests.

## Grouping

`--grouping` is set on `create` and decides what a queue entry is.

- `test` (default): one entry per test, with all its projects in `meta.projects`. The test ID has no project prefix.
- `project`: one entry per test and project, each with a single project in `meta.projects`. The test ID gets a `[project] ` prefix. See [test-selection.md](test-selection.md).

The grouping affects claiming. `BaseBatchHandler.getNextTest` in [base-batch-handler.ts](../../packages/core/src/batch/base-batch-handler.ts) works like this:

- With `test` grouping, every claim calls `ShardHandler.getNextTest`, the globally next test. The project argument is ignored.
- With `project` grouping, the first claim of a batch calls `getNextTest`. Every following claim calls `getNextTestByProject` with the project of the batch's first (or previous) test, so one batch contains tests of a single project. The adapter filters its queue by project (`meta.projects`), which is the less optimized query the [user guide](../guide/batching-and-grouping.md#grouping) mentions.
