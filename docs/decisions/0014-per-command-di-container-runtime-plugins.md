---
description: "Each command builds its own DI container, and storage adapters are loaded as runtime plugins."
---

# 0014. Per-command DI container and runtime plugins

Status: Accepted

Date: 2026-03-08

## Context

The CLI has the commands `init`, `create`, `run` and `create-report`, and each one works with a storage backend: file, PostgreSQL, MySQL, MongoDB, DynamoDB or Redis. Two requirements shaped how the code is organised.

1. A user needs only one backend. Installing six storage drivers for a CLI that talks to one of them is wasted. The [user guide](../guide/adapters.md) says: "Each adapter is an optional peer dependency — install only what you need."
2. A command opens resources that must be closed before the process ends: database pools and clients, browser servers started for each project, web servers from the Playwright config.

Before commit 5e8a2ff the adapter was one large class that every storage subclassed and the commands constructed it with a factory function. Commit 3eea0f4 had already moved the shared orchestration into base-class methods (a template method pattern) and left a few storage primitives for each adapter to implement. Commit 5e8a2ff then split the adapter into separate parts that are bound in a dependency injection container, created per command and unbound when the command ends. Commit ebe3a1f later moved this into the shared `handle()` wrapper.

## Decision

Each command invocation creates its own Inversify `Container`. [handle()](../../packages/core/src/commands/command-hoc.ts) builds it, passes it to the command body and, in a `finally` block, calls `container.unbindAllAsync()`. Unbinding runs the `@preDestroy` hooks of the bound services, which is how the pg pool, the mysql pool and the redis client are closed, also when the command throws. Browsers and web servers are not closed this way: the [shard environment](../../packages/core/src/runner/shard-environment.ts) stops them after the batch loop, before the shard is finished, because global teardown needs them and must run first.

Adapters are plugins that are loaded at runtime. [plugins-list.ts](../../packages/core/src/plugins-list.ts) holds the list of storage names. [plugin.ts](../../packages/core/src/helpers/plugin.ts) tries `import('@playwright-orchestrator/<name>')` for each name and skips the ones that are not installed. Every adapter package exports:

- `createOptions(command)`, which adds the adapter's CLI options to its subcommand (for example `run pg --connection-string ...`), and
- `register(container, options)`, which binds the adapter's classes to the tokens in [symbols.ts](../../packages/core/src/symbols.ts).

An adapter is split into the parts the interfaces describe: `Initializer`, `TestRunStore`, `ShardHandler` and `ReportReader`, with a connection class for the databases. Core code asks the container for a token and does not know which backend answers.

The file carries the comment "before renaming this file fix GHA workflow". [pr.yml](../../.github/workflows/pr.yml) names `**/plugins-list.ts` in the `files_ignore` of its changed-files step, which decides which projects CI tests. Rename the file only together with the workflow.

## Consequences

- Installing a backend is the only step to enable it, and a missing one is only a missing subcommand.
- A container lives as long as one command, so singletons are shared only within one command.
- A new service that holds an external resource for the whole command must have a `@preDestroy` hook and be bound in the container, or it is not closed when the command ends. A resource the shard environment starts is stopped in its teardown instead.
- Adding a storage backend means a new package, an entry in `plugins-list.ts` and the four classes. The steps are in CLAUDE.md and [adapters.md](../architecture/adapters.md).
- Every adapter implements the same interfaces, so a behaviour change to `ShardHandler`, `ReportReader` or `TestRunStore` has to be made in all six, and the shared e2e snapshots enforce it.
- The import path is built from the name, so a backend's package name has to be `@playwright-orchestrator/<name>`.
- A plugin that exists but fails to import for another reason (a missing driver, a syntax error) is also skipped without a message, because `loadPluginModule` ignores the error.
- See [overview.md](../architecture/overview.md).
