---
description: "Batches are selected exactly with --test-list, falling back to --grep when a title contains the separator."
---

# 0005. `--test-list` exact selection with a `--grep` fallback

Status: Accepted

Date: 2026-10-30

## Context

Each batch must run exactly the tests that were claimed for it, no more and no fewer. The selection method has changed twice:

1. Early versions selected tests by file and source location. Commit 4d357a1 (2026-08-15) replaced this with `--grep`, because Playwright parameterized tests are not unique by file and location: several generated cases can share one source position.
2. A `--grep` pattern is a regular expression matched against `project file describe... title @tags`. The earlier `--grep` pattern also matched a test whose title ends with another test's title. Commit 22908fc gives the example "admin can login" selecting "super admin can login".

Playwright 1.56 added `--test-list`, a file with one test per line. Playwright matches each segment of the line (project, file, title path) exactly, so a title that ends with another title cannot match.

`--test-list` has a limit that commit 99bbe57 found. Playwright splits a line on the character `›` whenever the line contains one. A test whose file or title contains `›` cannot be written as a line, and it was never selected and was marked failed ([0004](0004-missing-results-saved-as-failed.md)).

## Decision

[selectTests](../../packages/core/src/runner/batch-process.ts) picks the selection for each batch:

- When the installed Playwright is 1.56 or newer (`PlaywrightCli.supportsTestList` in [playwright-cli.ts](../../packages/core/src/helpers/playwright-cli.ts)) and no test of the batch has `›` in its file or title path (`canSelectWithTestList`), the runner writes a temporary file with [buildTestList](../../packages/core/src/helpers/test-list.ts), one line `[project] › file › title...` for each test and project, and passes `--test-list`.
- Otherwise it passes `--grep` with the patterns from [makeGrepPatterns](../../packages/core/src/helpers/regex.ts). Each pattern pins the project and the full title path, with an optional tag suffix. A serial group gets one pattern per child, and describes nested in the group may sit between the prefix and the child title.

The fallback decision is per batch. A batch with a `›` title falls back to `--grep` while other batches still use `--test-list`.

Playwright older than 1.56 is supported only through `--grep`. The runner prints a deprecation warning at the start of the shard (commit 51f8dcb), saying that support will be removed in a future release.

To build these lines the runner needs the full title path of each test. Commit 22908fc replaced `meta.title` with `meta.titlePath`, which also holds describe titles.

## Consequences

- On Playwright 1.56+ selection is exact. The `--grep` fallback is stricter than the first version, since it pins the project and the full path, but it is still a regular expression and is described as less exact than `--test-list` in the warning.
- Selecting nothing is not an error for Playwright. If a list or pattern matches no test, Playwright exits with code 0 and the tests never report, and [0004](0004-missing-results-saved-as-failed.md) saves them as failed.
- Dropping Playwright below 1.56 would still leave the `--grep` path needed for titles containing `›`.
- The temporary list file is removed in `BatchProcess.run`'s `finally` block and by its exit cleanup, see [shard-lifecycle.md](../architecture/shard-lifecycle.md).
- See [test-selection.md](../architecture/test-selection.md).
