---
description: 'Why Playwright Orchestrator exists, how to install it, and a quick start: init storage, create a run, start workers, re-run failures, merge reports.'
---

# Getting started

## The Problem

Playwright's `--shard` assigns tests to shards before execution starts. The assignment is fixed: if one shard draws the slow tests, it runs long while the others finish and sit idle. You can't rebalance mid-run, you can't retry just the failures without re-running the whole shard, and there's no history to learn from.

Playwright Orchestrator replaces pre-assignment with a shared queue. Workers pull tests at runtime — fast workers pick up more work automatically. Slow tests, flaky tests, and machine variance stop blocking your CI.

## Installation

Requires Node.js 22.8 or newer. Make sure Playwright is installed by following [Playwright's installation guide](https://playwright.dev/docs/intro#installation).

```bash
npm install @playwright-orchestrator/core --save-dev

npm install @playwright-orchestrator/<storage_plugin_name> --save-dev
```

Each storage adapter is an optional peer dependency — install only what you need. See [Storage adapters](./adapters.md).

## Quick Start

Each `run` command is a worker. Start as many as you need — on one machine or distributed across a fleet.

Links to full CI workflow examples: [MongoDB](https://github.com/rostmanrk/playwright-orchestrator/blob/main/.github/workflows/mongo.yml) · [DynamoDB](https://github.com/rostmanrk/playwright-orchestrator/blob/main/.github/workflows/dynamo-db.yml) · [PostgreSQL](https://github.com/rostmanrk/playwright-orchestrator/blob/main/.github/workflows/pg.yml)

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

Next: [How it works](./how-it-works.md) · [CLI reference](./cli.md)
