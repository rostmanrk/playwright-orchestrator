---
description: "A test that reports fewer results than expected is saved as failed. The runner trusts the result count, not the exit code."
---

# 0004. Missing results are saved as failed

Status: Accepted

Date: 2026-10-29

## Context

The runner reads test results from the reporter's output ([0003](0003-status-from-every-childs-last-result.md)). A Playwright process can end without reporting every result of its batch:

- It crashed, or a worker was killed.
- The config failed to load.
- No test matched the selection. Playwright exits with code 0 in that case, so the exit code cannot be used to detect it ([0005](0005-test-list-exact-selection-grep-fallback.md)).
- The process could not be spawned at all.

Before commit 1ecf478 the tests of such a batch were never saved. The commit message lists the effects: the shard exited 0 even with `--fail-on-test-failure`, the database adapters left the tests marked as ongoing so a repeat run skipped them, and the file adapter dropped them entirely.

## Decision

[BatchOutcome](../../packages/core/src/runner/batch-outcome.ts) compares, when Playwright has exited, the number of distinct child tests that reported a result with the number it expected (children of a serial group multiplied by the repeat count of each project). A test that reported fewer is:

- logged with its test ID and the Playwright exit code,
- marked failed in the terminal output,
- saved with status failed, and
- counted against the batch, which is then marked as failed.

The saved duration of a test with no results at all is its scheduled estimate (`test.ema`) and not `0`. A zero would pull its EMA towards zero with every missed run and move the test toward the end of the queue ([0001](0001-ema-longest-first-with-failure-weight.md)). A test with some results saves their summed duration.

When the test-list file cannot be written or Playwright cannot be started (`PlaywrightCli.run` rejects), [batch-process.ts](../../packages/core/src/runner/batch-process.ts) saves every test of the batch as failed through the same path, and returns the error with the outcomes.

The runner does not trust the exit code to tell it whether the tests ran. It trusts the count of reported results.

## Consequences

- A test that is lost for an infrastructure reason shows up in the report as failed and is queued again by a repeat run, in the same way as a test that failed in its own code.
- A failure is not always the test's fault. A flaky environment adds failures to a test's history, which raises its failure weight in [0001](0001-ema-longest-first-with-failure-weight.md).
- If the expected count is computed wrongly, for example for a new kind of grouping, tests that passed are saved as failed. The expected count has to be updated together with any change to how tests expand into child tests.
- A shard that is killed outright (SIGKILL, power loss) never saves its batch's results. Those claims are recovered through the heartbeat, see [0006](0006-claims-and-heartbeat-dead-shard-detection.md).
- Tests that Playwright reports as interrupted do have results, which count as not ok, so they are saved as failed by the normal status rule ([0008](0008-graceful-sigint-two-signal-exit.md)). A test an interrupt stopped before it began has no result and is saved by this decision.
- See [test-status.md](../architecture/test-status.md) and [test-selection.md](../architecture/test-selection.md).
