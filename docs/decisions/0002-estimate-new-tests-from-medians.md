---
description: "A test without history is estimated from the median EMA of its file, then of its projects, then from its timeout."
---

# 0002. Estimate new tests from medians

Status: Accepted

Date: 2026-12-06

## Context

A test with no history has no EMA. Until this decision it was valued at its timeout ([0001](0001-ema-longest-first-with-failure-weight.md) originally fell back to the timeout, from commit 3f29de4). Two problems followed, both stated in commit 80a6e6b:

- A new test went to the front of the queue.
- The `remainingTime` counter, which sizes auto batches ([0016](0016-auto-batch-mode.md)), is the sum of the queued `ema` values. A few new tests inflated it and made early batches too large.

## Decision

`createNewTestEstimator` in [base-test-run-creator.ts](../../packages/core/src/adapters/base-test-run-creator.ts) estimates a test without an EMA with the first of these that exists:

1. The median EMA of the tests with history in the same file.
2. The median EMA of the tests with history in the same projects. A test with several projects pools the tests of all of them.
3. The test's timeout.

Rules:

- Serial groups (tests with `meta.children`) are left out of the medians. Their EMA covers every test in the group, so including them would inflate the estimate of a single test.
- A new serial group is estimated as the median multiplied by its number of tests.
- An estimate is capped at the test's timeout, since a test cannot run longer than that.
- The medians are computed once per `create`. File medians are built in one pass and project medians are cached by the test's project list. Commit 229e302 added this after the project median was being sorted again for every new test whose file had no history.

The estimate is a sort value only. The real EMA starts from the first measured duration, because `calculateEMA` takes the current duration as is when the stored EMA is `0`.

## Consequences

- New tests are placed among tests of similar size and no longer jump to the front.
- The sum used for `remainingTime` is closer to the actual work, so auto batches are sized more accurately on runs that contain new tests.
- The estimate for a new test is only as good as its neighbours. In a file or project whose tests differ widely in duration it can be off in either direction, and when nothing in the file or project has history the timeout is still used.
- Coverage is in [base-test-run-creator.test.ts](../../tests/unit/base-test-run-creator.test.ts). The user-facing summary is in [scheduling.md](../architecture/scheduling.md).
