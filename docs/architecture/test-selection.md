---
description: "How tests are identified in storage and how a batch becomes Playwright arguments with --test-list or --grep."
---

# Test selection

A batch is a list of `TestItem`s. The runner has to make Playwright run exactly those tests and nothing else. This page covers how a test is identified in storage and how the batch is turned into Playwright arguments. For the user-facing description of IDs see the user guide section on [test identifiers](../guide/how-it-works.md#test-identifiers).

## Test IDs

[get-test-id.ts](../../packages/core/src/helpers/get-test-id.ts) builds the ID that history is stored under. The first rule that applies wins:

1. A custom annotation set with `id()` from `@playwright-orchestrator/core/annotations`: `{custom_id}`.
2. The file and the title are equal, which is how a serial group at the file level is recorded: `{file}`.
3. Otherwise `{file} > {title}`. For a serial group the title is the group's title, so the ID is `{file} > {group_title}`.

With `--grouping project` every ID gets the prefix `[{project}] `. With the default `--grouping test` there is no prefix and one ID covers all projects of the test.

The same function is used by `create` ([BaseTestRunCreator](../../packages/core/src/adapters/base-test-run-creator.ts)) and by the Playwright reporter ([test-result-reporter.ts](../../packages/core/src/playwright-tools/test-result-reporter.ts)), and they must agree. Both find the entry a test is stored as with [test-identity.ts](../../packages/core/src/playwright-tools/test-identity.ts): the outermost serial suite around the test, or the test itself. So every test of a serial group reports the group's ID, and the batch process maps events by stored IDs only. Children are not identified by their titles, which can repeat inside a group or match a test elsewhere in the file.

IDs must be unique within a run. `create` fails with an error naming both tests if two tests share an ID.

## Building the Playwright arguments

`BatchProcess.run` and `buildArgs` in [batch-process.ts](../../packages/core/src/runner/batch-process.ts) build the argument list in this order:

1. The selection (`--test-list <file>` or `--grep <pattern>`).
2. The Playwright arguments saved by `create` (`config.args`).
3. `--workers 1`. Parallelism comes from the batch loop, not from Playwright.
4. `--reporter blob,@playwright-orchestrator/core/test-result-reporter`.
5. One `--project` for each distinct project in the batch.

The batch runs Playwright through the `PlaywrightCli` the shard environment gives it ([shard-environment.ts](../../packages/core/src/runner/shard-environment.ts)), which appends `--config` with the temporary config. The process is started by `PlaywrightCli` in [playwright-cli.ts](../../packages/core/src/helpers/playwright-cli.ts), which runs Playwright's own `cli.js` with `process.execPath`.

## `--test-list` (Playwright 1.56 and later)

`PlaywrightCli.supportsTestList` compares the installed Playwright version with 1.56. When it is supported and the batch allows it, [test-list.ts](../../packages/core/src/helpers/test-list.ts) writes a temporary file in the system temp directory with one line for each test and project:

```
[chromium] › tests/login.spec.ts › Login › shows an error
```

The line is `[project]`, the file and the test's `titlePath` joined with `›`. `titlePath` holds the describe titles followed by the test title. For a serial group it is the path to the group, and it is empty when the whole file is serial, so the line is just project and file.

Playwright matches every segment exactly. A test is therefore never selected because its title ends with another test's title, which a regular expression over the full title can do. Why this is preferred: [ADR 0005](../decisions/0005-test-list-exact-selection-grep-fallback.md).

### When a batch cannot use a test list

Playwright splits a test-list line on `›` whenever the line contains one. A file path or title that itself contains `›` would be split into the wrong segments. `canSelectWithTestList` checks the file and every `titlePath` part of every test in the batch. If any of them contains `›`, the whole batch is selected with `--grep` instead. Titles with a plain `>` are fine, because the separator is `›` only.

## `--grep` fallback (before Playwright 1.56)

Older Playwright has no `--test-list`. The runner then prints a deprecation warning at the start of the shard and passes one `--grep` with the patterns of all tests joined by `|`. [regex.ts](../../packages/core/src/helpers/regex.ts) builds them.

Playwright matches `--grep` against the string `project file describe… title @tags`. Each pattern is anchored so it pins both ends:

```
(?:^| )<project> (?:\S*/)?<file> <titlePath joined by space>(?: @\S+)*$
```

- The project and every path segment are regular-expression escaped.
- The optional `(?:\S*/)?` lets the file be matched with a directory prefix.
- The trailing `(?: @\S+)*$` allows tags but nothing else, so a longer title does not match.
- A test in several projects gets one pattern per project.
- A serial group gets one pattern per child: the group prefix, then `(?:.+ )?` for describes nested inside the group, then the child's title. The children come from `meta.children`.

This is less exact than a test list, which is why the runner warns.

## Tests that never run

If no test matches, Playwright still exits with code 0. It also exits without a result for a test when it crashes or a worker is killed. The runner does not trust the exit code. [BatchOutcome](../../packages/core/src/runner/batch-outcome.ts) counts the results received for each test and fails the tests that did not report all of theirs. See [test-status.md](test-status.md) and [ADR 0004](../decisions/0004-missing-results-saved-as-failed.md).
