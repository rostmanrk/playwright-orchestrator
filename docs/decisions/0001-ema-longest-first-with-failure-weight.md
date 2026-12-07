---
description: "The queue is sorted longest first by an EMA of past durations, weighted up for tests that failed recently."
---

# 0001. EMA, longest first, with failure weight

Status: Accepted

Date: 2025-02-04

## Context

The orchestrator starts shards that pull tests from a shared queue. The order of that queue decides how evenly the shards finish. If the long tests are claimed last, one shard ends up running a long test alone while the others are idle.

The first version ordered tests by their configured timeout. A timeout is a ceiling set by the author, not a measure of how long the test takes, so tests with the default timeout were all ordered as equals. The README at that point listed "Smarter test ordering based on previous execution duration" as planned work.

Playwright's own `--shard` option is not an option for this goal. It assigns tests to shards before the run starts, splits them by test count, and cannot rebalance while the run is going. The user guide compares the two in [Why not native sharding?](../guide/why-not-native-sharding.md).

## Decision

`create` sorts the queue by a value computed from stored history, longest first:

```
k   = 2 / (window + 1)
EMA = current * k + previous_ema * (1 - k)
value = EMA * (failure_count / history_window + 1)     (only when failure_count > 0)
```

- `calculateEMA` in [result-recording.ts](../../packages/core/src/adapters/result-recording.ts) runs every time a result is saved. A test with no stored EMA starts at its first duration.
- `extractCompareValue` in [base-test-run-creator.ts](../../packages/core/src/adapters/base-test-run-creator.ts) applies the failure weight and `sortTests` sorts descending.
- `window` is `--history-window` (default 10). It limits how many results are kept per test and is the divisor of the failure ratio.
- Tests with no history get an estimate instead, see [0002](0002-estimate-new-tests-from-medians.md).

An EMA reacts to a change in a test's duration within a few runs, and a run needs only the last `window` results per test. The failure weight is there because a test that failed within the window is more likely to fail again (the reasoning in the README of commit 3f29de4). Weighting it up starts flaky tests early.

## Alternatives considered

- Order by timeout, as the first version did. Replaced by this decision in commit 3f29de4 because timeouts say little about real duration.
- Playwright's native sharding. It splits statically by test count, so it cannot balance by duration, put flaky tests first, or keep history between runs.

## Consequences

- The scheduling quality depends on the stored history. The first run of a new project has no EMA and uses estimates.
- The stored `ema` on a queued test is the failure-weighted value, not the plain EMA. The batch handlers and the remaining-time counter therefore also see the weight ([0016](0016-auto-batch-mode.md)).
- The file adapter keeps its queue in ascending order and pops from the end, so the longest test is still claimed first.
- Changing the formula changes the order of every existing project's queue at the next `create`. [base-test-run-creator.test.ts](../../tests/unit/base-test-run-creator.test.ts) covers the sort, and the e2e snapshots in `tests/__snapshots__` depend on it.
- See [scheduling.md](../architecture/scheduling.md) for the full description.
