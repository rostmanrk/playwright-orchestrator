---
description: 'How the pass or fail status and the duration of a test or serial group are decided from Playwright results.'
---

# Test status

Each queue entry ends a run as `Passed` or `Failed` ([TestStatus](../../packages/core/src/types/test-info.ts)). An entry is a test, or a serial group, which Playwright reports as several tests. The decision is made by the batch outcome module, [batch-outcome.ts](../../packages/core/src/runner/batch-outcome.ts). The batch process, [batch-process.ts](../../packages/core/src/runner/batch-process.ts), feeds it the events of [test-result-reporter.ts](../../packages/core/src/playwright-tools/test-result-reporter.ts).

## Events

The reporter runs inside the Playwright process. For every `onTestBegin` and `onTestEnd` it prints one JSON line ([TestReportEvent](../../packages/core/src/types/reporter.ts)) with the project, the test's ID, the Playwright `ok` value and the result (`status`, `duration`, `retry`, `error`). The runner reads the lines from Playwright's stdout. Lines on stderr are ignored, and a line that does not parse is reported as an error.

The batch outcome keeps, for every entry in the batch, the list of results it received. Each result is tagged with a `childId`: one Playwright test within the entry, built from the entry's test ID, the project, the repeat index and the test's title path (describe titles and title, which the reporter sends). The key is unique within the batch. It is built by `childIdOf`, and the batch progress keys its child rows by it too. `retry` tells attempts of the same child apart.

## Status is decided when Playwright exits

Results are only final when the Playwright process exits. A serial group reports the tests after a failure as skipped, and Playwright can still retry the group afterwards. A status taken from a single event could therefore be wrong. While Playwright runs, the batch outcome only collects events and the batch progress shows them. When Playwright exits, the batch process asks the batch outcome for the status of every test in the batch (`finish`) and saves it. See [ADR 0003](../decisions/0003-status-from-every-childs-last-result.md).

## The pass rule

A test passes when, in every project, at least one repeat passed. A repeat passes when the last result of each of its children is ok. In other words:

```
passed = for every project:
             any repeat (repeatEachIndex):
                 every child: its last result is ok
```

`computeStatus` builds this from the stored results, keeping the last result received for each project, repeat and child. Looking at every child is what makes serial groups correct. After a failure in a group, Playwright reports the remaining children as skipped with `test.ok() === true`. Judging by the group's last event would pass a group that failed.

`repeatEach` follows the same logic: the test passes if any of its repeats passed.

## `ok()` and interrupted tests

`test.ok()` is `true` for a test that was interrupted, and for a serial-group test that was skipped after a failure. The reporter corrects the first case: it sends `ok: result.status !== 'interrupted' && test.ok()`. An interrupted result is therefore never ok, and a test stopped by a signal fails. The second case is handled by the pass rule above, because the failed child fails the repeat.

## Tests that did not report

For every entry the batch outcome computes how many child runs it expects: the number of children (1 for a plain test) times `repeatEach`, summed over the entry's projects. If fewer distinct child runs reported a result when Playwright exited, the entry is saved as failed. This covers a crash, a killed worker, a config error, and the case where `--test-list` or `--grep` matched nothing, which Playwright reports as success.

The effects:

- An error is printed for each such test, naming the exit code, the start error when Playwright did not start, or that the shard was interrupted.
- The test appears as failed in the reports instead of being missing.
- A repeat run queues it again, because it is failed.
- The batch is marked as failed in the console output.

Reasons: [ADR 0004](../decisions/0004-missing-results-saved-as-failed.md). The same path is used when Playwright cannot be started (see [shard-lifecycle.md](shard-lifecycle.md)).

## Duration

The duration saved for an entry is the sum of the durations of all its results: every retry of every child in every project and repeat. This is the time the entry cost the shard.

When nothing was reported at all, the duration falls back to the entry's scheduled estimate (`test.ema`) so the EMA is not pulled towards zero by a test that did not run. The duration then goes to `recordResult` in [result-recording.ts](../../packages/core/src/adapters/result-recording.ts), which computes the new EMA, history and report row inside the shard handler's `recordTestResult`. See [scheduling.md](scheduling.md).

## Saving

When Playwright exits, the batch process calls `shardHandler.recordTestResult` for every test of the batch in parallel and waits for all of them, even when one fails. Core appends a history item (status, duration, host time), trims the history to `--history-window` and computes the new EMA and the report; the adapter stores them atomically, and the test no longer counts as claimed. The console shows the batch as passed only if every test was reported and saved, so a batch whose tests did not all report is shown as failed even though their results were saved.

The batch process returns the entry outcomes whose results were saved to the runner. The runner prints the shard summary from the outcomes of every batch, and the shard passed when every outcome passed; `--fail-on-test-failure` uses that.
