---
description: 'Packages, the create and run flows, dependency injection, runtime plugins and the source tree.'
---

# Overview

Playwright Orchestrator splits Playwright tests across shards and workers. Every shard runs the same `run` command and pulls work from a shared queue in a storage backend. Tests are ordered by an exponential moving average (EMA) of their past durations and failures. For user-facing behavior see [How it works](../guide/how-it-works.md).

## Packages

| Package                                        | Role                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------- |
| [packages/core](../../packages/core)           | CLI, runner, scheduling, adapter interfaces and shared base classes |
| [packages/file](../../packages/file)           | Storage in local JSON files. The simplest adapter                   |
| [packages/pg](../../packages/pg)               | PostgreSQL                                                          |
| [packages/mysql](../../packages/mysql)         | MySQL                                                               |
| [packages/mongo](../../packages/mongo)         | MongoDB                                                             |
| [packages/dynamo-db](../../packages/dynamo-db) | DynamoDB                                                            |
| [packages/redis](../../packages/redis)         | Redis                                                               |

The adapters are described in [adapters.md](adapters.md).

## The `create` flow

`create` prepares a run and prints its `runId`. It does not run any test.

1. [create.ts](../../packages/core/src/commands/create.ts) parses the options and calls `TestRunCreator.create`. `--batch-target` is required for the `time` and `count` batch modes.
2. [PlaywrightRunInfoLoader](../../packages/core/src/adapters/playwright-run-info-loader.ts) runs `playwright test --list` with the [run-info-reporter](../../packages/core/src/playwright-tools/run-info-reporter.ts) and reads one JSON line with the config and the test tree.
3. [RunBuilder](../../packages/core/src/playwright-tools/run-builder.ts) collects each test, or each serial group as one entry, with its projects, timeout, annotations, children and title path. A test that exists in several projects is one entry with several projects.
4. [TestRunCreator](../../packages/core/src/adapters/test-run-creator.ts) turns the entries into `TestItem`s (one per test, or one per test and project with `--grouping project`), drops projects that are only dependencies or teardowns, rejects duplicate test IDs, loads the test history from the adapter's `TestRunStore` and sorts the tests. See [scheduling.md](scheduling.md).
5. The adapter's `TestRunStore` saves the run, the sorted queue and the remaining-work counters, and the CLI prints the `runId`.

## The `run` flow

[run.ts](../../packages/core/src/commands/run.ts) validates the options, binds the services and calls `TestRunner.runTests` in [test-runner.ts](../../packages/core/src/runner/test-runner.ts).

1. `startShard` registers the shard and returns the run config. If the run was finished, this starts a repeat run. See [shard-lifecycle.md](shard-lifecycle.md).
2. The runner stops if the run was created by a different CLI version ([ADR 0013](../decisions/0013-runs-resumable-only-by-same-version.md)).
3. The heartbeat starts ([heartbeat.ts](../../packages/core/src/runner/heartbeat.ts)). From here on `finishShard` always runs.
4. [ShardEnvironment](../../packages/core/src/runner/shard-environment.ts) starts the shard environment. It loads the Playwright config, then starts browser servers and web servers in parallel ([browser-manager.ts](../../packages/core/src/runner/browser-manager.ts), [web-server-manager.ts](../../packages/core/src/runner/web-server-manager.ts)). It writes a temporary Playwright config that disables the web server, global setup and project dependencies, and points projects at the browser servers, whose endpoints it writes into the file. Setup projects, teardown projects and batches run Playwright through a `PlaywrightCli` that adds `--config` with the temporary config.
5. [GlobalSetupManager](../../packages/core/src/runner/global-setup-manager.ts) runs global setup, then [SetupProjectManager](../../packages/core/src/runner/setup-project-manager.ts) runs the setup projects. Each part of the environment starts with its stop, and the environment stops them in reverse. The batch loop then runs inside the environment.
6. The batch loop ([batch-loop.ts](../../packages/core/src/runner/batch-loop.ts)) claims batches while a worker slot is free. [BatchClaimer](../../packages/core/src/batch/batch-claimer.ts) claims each batch through the `ShardHandler`, sized by `--batch-mode`. See [scheduling.md](scheduling.md).
7. For each batch, [BatchProcess](../../packages/core/src/runner/batch-process.ts) spawns `playwright test` through the `PlaywrightCli` in [playwright-cli.ts](../../packages/core/src/helpers/playwright-cli.ts) with `--workers 1` and two reporters: `blob` and [test-result-reporter](../../packages/core/src/playwright-tools/test-result-reporter.ts). The reporter prints one JSON line per test begin and end.
8. The batch process parses the lines and feeds them to [BatchOutcome](../../packages/core/src/runner/batch-outcome.ts). When Playwright exits, the batch outcome decides each test's status and the batch process saves the results through the adapter. See [test-status.md](test-status.md).
9. After the loop the environment is torn down: teardown projects, global teardown, the temporary config, web servers, browsers. Then the summary is printed and `finishShard` marks the run finished.

Running `run` on a finished run starts a repeat run: failed tests, tests whose shard died, and tests never claimed go back on the queue.

## Dependency injection

- [command-hoc.ts](../../packages/core/src/commands/command-hoc.ts) `handle()` creates an Inversify container for each command invocation. When the command ends it calls `unbindAllAsync`, which runs `@preDestroy` hooks. This is how database pools and clients are closed. Browsers and web servers are stopped by the shard environment. On an error, `handle()` writes the full error to a private log file in the temp directory ([ADR 0015](../decisions/0015-private-complete-error-logs.md)).
- Tokens are in [symbols.ts](../../packages/core/src/symbols.ts) (`SYMBOLS`).
- `run` binds its services in `registerServices()` in [run.ts](../../packages/core/src/commands/run.ts). The batch modes are policy functions inside [BatchClaimer](../../packages/core/src/batch/batch-claimer.ts), which is bound once.
- The adapter's `register` function binds `Initializer`, `TestRunStore`, `ShardHandler` and `ReportReader`.

Why a container per command and runtime plugins: [ADR 0014](../decisions/0014-per-command-di-container-runtime-plugins.md).

## Plugins

Storage adapters are optional peer dependencies. [plugins-list.ts](../../packages/core/src/plugins-list.ts) lists their names. [plugin.ts](../../packages/core/src/helpers/plugin.ts) imports `@playwright-orchestrator/{name}` at runtime for each entry and skips packages that are not installed. Each adapter exports:

- `register(container, options)`: binds the adapter classes in the container.
- `createOptions(command)`: adds the adapter's CLI options to its subcommand, for example `run pg` or `create redis`.

Adding an adapter is covered in [adapters.md](adapters.md#adding-a-storage-adapter).

## Source tree

| Path under `packages/core/src`                                | Contents                                                                                       |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [commands/](../../packages/core/src/commands)                 | CLI commands (`init`, `create`, `run`, `create-report`), the `handle()` wrapper                |
| [runner/](../../packages/core/src/runner)                     | `TestRunner`, batch process, batch outcome, browser, web server, setup managers                |
| [batch/](../../packages/core/src/batch)                       | Batch claimer with the `off`, `count`, `time` and `auto` policies                              |
| [adapters/](../../packages/core/src/adapters)                 | Adapter interfaces, result recording, `TestRunCreator`, run info loader                        |
| [helpers/](../../packages/core/src/helpers)                   | Test IDs, test list, grep patterns, spawning Playwright, Playwright internals, claims, signals |
| [playwright-tools/](../../packages/core/src/playwright-tools) | Code that runs inside Playwright: reporters, `RunBuilder`, `annotations.cts`                   |
| [reporters/](../../packages/core/src/reporters)               | Report output for `create-report`                                                              |
| [types/](../../packages/core/src/types)                       | Shared types and the `RunStatus` and `TestStatus` values                                       |

`playwright-tools/annotations.cts` is CommonJS on purpose: user test files import it as `@playwright-orchestrator/core/annotations`.

Tests live in [tests/](../../tests): `unit` (no processes), `integration` (spawn the built CLI and Playwright) and `e2e` (every storage adapter). The e2e suite shared by all adapters is [storage-suite.ts](../../tests/utils/storage-suite.ts).
