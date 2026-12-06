# Playwright Orchestrator

A distributed, queue-based test runner for Playwright — replaces static sharding with dynamic worker scheduling.

[![npm version](https://img.shields.io/npm/v/@playwright-orchestrator/core)](https://www.npmjs.com/package/@playwright-orchestrator/core)
[![License](https://img.shields.io/npm/l/@playwright-orchestrator/core)](LICENSE.md)
[![CI](https://github.com/rostmanrk/playwright-orchestrator/actions/workflows/pr.yml/badge.svg)](https://github.com/rostmanrk/playwright-orchestrator/actions/workflows/pr.yml)
[![Node.js](https://img.shields.io/node/v/@playwright-orchestrator/core)](https://nodejs.org)

**[📖 Documentation](https://rostmanrk.github.io/playwright-orchestrator/)** · [Getting started](https://rostmanrk.github.io/playwright-orchestrator/guide/getting-started) · [Commands](https://rostmanrk.github.io/playwright-orchestrator/guide/cli) · [Storage adapters](https://rostmanrk.github.io/playwright-orchestrator/guide/adapters) · [Migration guide](https://rostmanrk.github.io/playwright-orchestrator/guide/migration)

## The Problem

Playwright's `--shard` assigns tests to shards before execution starts. The assignment is fixed: if one shard draws the slow tests, it runs long while the others finish and sit idle. You can't rebalance mid-run, you can't retry just the failures without re-running the whole shard, and there's no history to learn from.

Playwright Orchestrator replaces pre-assignment with a shared queue. Workers pull tests at runtime — fast workers pick up more work automatically. Slow tests, flaky tests, and machine variance stop blocking your CI.

## Features

- **Dynamic queue.** Workers pull tests at runtime, so no shard sits idle while another works through the slow tests.
- **EMA scheduling.** Tests run longest first, ordered by an exponential moving average of past durations, with flaky tests weighted up.
- **Retry only failures.** Start the same run again and only failed tests, or tests from a shard that died, run again.
- **Six storage backends.** File, PostgreSQL, MySQL, MongoDB, DynamoDB or Redis. Install only the adapter you use.

## Quick Start

Each `run` command is a worker. Start as many as you need — on one machine or distributed across a fleet.

Links to full CI workflow examples: [MongoDB](https://github.com/rostmanrk/playwright-orchestrator/blob/main/.github/workflows/mongo.yml) · [DynamoDB](https://github.com/rostmanrk/playwright-orchestrator/blob/main/.github/workflows/dynamo-db.yml) · [PostgreSQL](https://github.com/rostmanrk/playwright-orchestrator/blob/main/.github/workflows/pg.yml)

**0. Install** the core package and one [storage adapter](https://rostmanrk.github.io/playwright-orchestrator/guide/adapters) (requires Node.js 22.8 or newer):

```bash
npm install @playwright-orchestrator/core @playwright-orchestrator/pg --save-dev
```

**1. Initialize storage** (one-time, requires write table permissions):

```bash
npx playwright-orchestrator init pg --connection-string "postgres://username:password@localhost:5432/postgres"
```

**2. Create a run** (once per CI run, outputs a `runId`):

```bash
npx playwright-orchestrator create pg --connection-string "postgres://username:password@localhost:5432/postgres" --workers 2
> 019464f7-1488-75d1-b5c0-5e7d3dde9195
```

**3. Start workers** (run in parallel — each pulls tests from the queue independently):

```bash
npx playwright-orchestrator run pg --connection-string "postgres://username:password@localhost:5432/postgres" --run-id 019464f7-1488-75d1-b5c0-5e7d3dde9195
```

**4. Re-run failed tests** — repeat step 3 using the same `runId` (rerun any shard). The tool automatically picks up only failed tests from the previous run.

**5. Merge reports** using [Playwright's merge-reports CLI](https://playwright.dev/docs/test-sharding#merge-reports-cli):

```bash
npx playwright merge-reports ./blob-reports --reporter html
```

## 📖 Documentation

Full documentation: **[rostmanrk.github.io/playwright-orchestrator](https://rostmanrk.github.io/playwright-orchestrator/)**

- [Getting started](https://rostmanrk.github.io/playwright-orchestrator/guide/getting-started): installation and quick start
- [How it works](https://rostmanrk.github.io/playwright-orchestrator/guide/how-it-works): EMA scheduling and test identifiers
- [Why not native sharding?](https://rostmanrk.github.io/playwright-orchestrator/guide/why-not-native-sharding)
- [Batching and grouping](https://rostmanrk.github.io/playwright-orchestrator/guide/batching-and-grouping)
- [Storage adapters](https://rostmanrk.github.io/playwright-orchestrator/guide/adapters): [file](https://rostmanrk.github.io/playwright-orchestrator/guide/adapters/file), [DynamoDB](https://rostmanrk.github.io/playwright-orchestrator/guide/adapters/dynamo-db), [PostgreSQL](https://rostmanrk.github.io/playwright-orchestrator/guide/adapters/pg), [MySQL](https://rostmanrk.github.io/playwright-orchestrator/guide/adapters/mysql), [Redis](https://rostmanrk.github.io/playwright-orchestrator/guide/adapters/redis), [MongoDB](https://rostmanrk.github.io/playwright-orchestrator/guide/adapters/mongo)
- [Commands and options](https://rostmanrk.github.io/playwright-orchestrator/guide/cli)
- [Migration guide](https://rostmanrk.github.io/playwright-orchestrator/guide/migration)
- [Developer docs](https://rostmanrk.github.io/playwright-orchestrator/developers): architecture and design decisions

For AI tools: [llms.txt](https://rostmanrk.github.io/playwright-orchestrator/llms.txt) and [llms-full.txt](https://rostmanrk.github.io/playwright-orchestrator/llms-full.txt).

## 💻 Development

Make sure podman and compose is installed. They used for tests and local development.

Build with `pnpm build` or use `pnpm watch`.

See packages.json .scripts section for more commands.

## Contributing

Issues and pull requests are welcome. If something doesn't work as expected, please [open an issue](https://github.com/rostmanrk/playwright-orchestrator/issues).

The best way to support this project is to star it on GitHub and share it with your colleagues or the community.

## ⚖️ License

Licensed under the Apache License 2.0. See LICENSE.md for details.
