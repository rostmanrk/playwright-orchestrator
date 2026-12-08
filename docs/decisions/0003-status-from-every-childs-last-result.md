---
description: "Test status is decided once, when Playwright exits, from the last result of every child test."
---

# 0003. Status from every child's last result

Status: Accepted

Date: 2026-10-29

## Context

The runner learns about tests from a reporter that prints one JSON line per Playwright `onTestBegin` and `onTestEnd` ([test-result-reporter.ts](../../packages/core/src/playwright-tools/test-result-reporter.ts)). Deciding pass or fail from these events one at a time gave wrong answers, as commit c810b6f describes:

- The shard summary and `--fail-on-test-failure` used the `ok` flag of whichever result arrived last. A test that failed in one project could count as passed if another project's result arrived after it.
- After a failure inside a serial group, Playwright reports the remaining tests of the group as skipped, and `test.ok()` is `true` for them. Failing serial groups were saved as passed and were never re-run.
- A group could be saved before its retry had finished.
- `test.ok()` is also `true` for a test stopped by an interrupt, so an interrupted test looked like a pass ([0008](0008-graceful-sigint-two-signal-exit.md)).

A queue entry is not always one Playwright test. It can be a serial group of several tests, and with the default `--grouping test` it covers every project and every `repeatEach` repetition of the test.

## Decision

[BatchOutcome](../../packages/core/src/runner/batch-outcome.ts) only collects events while Playwright runs. [TestEventHandler](../../packages/core/src/runner/test-event-handler.ts) asks it for the status of every test of the batch and saves it once, in `onExit`, when the Playwright process has exited and the results are final.

`computeStatus` groups the collected results by project, then by repeat (`repeatEachIndex`), then by child test (a serial group's member, or the test itself), and keeps the last result of each child. Then:

- A repeat passes when the last result of every child is ok.
- A project passes when at least one of its repeats passed.
- The test passes only when every project passed.

The reporter reports `ok` as `result.status !== 'interrupted' && test.ok()`, because `test.ok()` ignores interrupted results.

Looking at every child, and not only the last event, is what makes skipped members of a serial group count: their last result is "ok" but the member that failed before them also has a last result, which is not ok.

The handler also uses the results to show progress, but status shown during the run is for display. The saved status comes from `onExit`. Tests that did not report all of their results are handled in [0004](0004-missing-results-saved-as-failed.md).

## Consequences

- A result is saved only after the batch's Playwright process exits. A shard that dies mid-batch saves nothing for that batch, which is the situation [0006](0006-claims-and-heartbeat-dead-shard-detection.md) covers.
- The saved duration is the sum of every reported result of the test, including retries.
- The shard summary and the saved status use the same function, so they agree.
- The decision depends on Playwright's `ok()` semantics. If Playwright changes how it reports skipped or interrupted tests, [batch-outcome.test.ts](../../tests/unit/batch-outcome.test.ts) is the place to update first.
- The full flow is in [test-status.md](../architecture/test-status.md).
