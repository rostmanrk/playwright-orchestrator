# Playwright Orchestrator

A distributed, queue-based test runner for Playwright — replaces static sharding with dynamic worker scheduling.

[![npm version](https://img.shields.io/npm/v/@playwright-orchestrator/core)](https://www.npmjs.com/package/@playwright-orchestrator/core)
[![License](https://img.shields.io/npm/l/@playwright-orchestrator/core)](LICENSE.md)
[![CI](https://github.com/rostmanrk/playwright-orchestrator/actions/workflows/pr.yml/badge.svg)](https://github.com/rostmanrk/playwright-orchestrator/actions/workflows/pr.yml)
[![Node.js](https://img.shields.io/node/v/@playwright-orchestrator/core)](https://nodejs.org)

## The Problem

Playwright's `--shard` assigns tests to shards before execution starts. The assignment is fixed: if one shard draws the slow tests, it runs long while the others finish and sit idle. You can't rebalance mid-run, you can't retry just the failures without re-running the whole shard, and there's no history to learn from.

Playwright Orchestrator replaces pre-assignment with a shared queue. Workers pull tests at runtime — fast workers pick up more work automatically. Slow tests, flaky tests, and machine variance stop blocking your CI.

## Quick Start

Each `run` command is a worker. Start as many as you need — on one machine or distributed across a fleet.

Links to full CI workflow examples: [MongoDB](.github/workflows/mongo.yml) · [DynamoDB](.github/workflows/dynamo-db.yml) · [PostgreSQL](.github/workflows/pg.yml)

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

## How It Works

```
Shared Queue (Redis / PostgreSQL / MongoDB / ...)
       ↓              ↓              ↓
  [Worker 1]     [Worker 2]     [Worker N]
       ↓              ↓              ↓
  Playwright     Playwright     Playwright
```

Each worker runs the same `playwright-orchestrator run` command and loops independently:

1. Pull the next test (or batch) from the shared queue
2. Execute with Playwright, emit a blob report
3. Report the result — duration and pass/fail update the scheduling model
4. Repeat until the queue is empty

Workers don't coordinate directly. Fast workers naturally pick up more tests. Slow machines or flaky tests don't block the others.

### EMA Scheduling

**Tests are ordered as follows:**

1. A test with no previous runs gets an estimate from known tests: the median duration of tests in its file, then of tests in its projects, and otherwise its default timeout (runtime timeouts are ignored, see [this PR](https://github.com/rostmanrk/playwright-orchestrator/pull/34)). A new serial group is estimated as that median times its number of tests. An estimate never exceeds the timeout.
2. Take the [EMA (Exponential Moving Average)](https://en.wikipedia.org/wiki/Moving_average#Exponential_moving_average) of the test duration. The window size can be changed in [`create`](#create) command, default value is 10. **Smaller value strips previous history.**
3. If there was a failed test in the chosen window, it is more likely to fail again. Therefore, the formula is adjusted as follows:

    - Calculate the EMA of the test duration.
    - Adjust the EMA by adding a factor based on the percentage of failed tests in the window.
    - The final formula is: `EMA + EMA * (% of failed tests in window)`

    **Example:**

    - If the EMA of the test duration is 2 minutes and 4 of 10 tests in the window failed, the adjusted duration would be:
      `2 + 2 * 0.4 = 2.8 minutes`

**Serial tests duration is a sum of all included tests.**

### Test identifiers

In order to keep history of tests, they need to be identified. There are multiple possible cases:

1. Default id: `{file} > {title of the test}`.
2. Serial test id: `{file} > {title of the parent group}`.
3. Serial test defined at the file level: `{file}`.
4. Custom Id: `{custom id}`.
5. `[{project}] ` added to beginning if `--grouping project`

In case some of these attributes changed, test history would be recreated. To preserve test history between changes, you can add a **static** attribute. Adding an id to an existing test would recreate the history as well.

**✅ Examples**

```
import { id } from '@playwright-orchestrator/core/annotations';
test('test', { annotation: id('#custom_id') }, () => {
    // test code
}
```

```
import { id } from '@playwright-orchestrator/core/annotations';
test.describe('serial tests', { annotation: id('#custom_id') }, () => {
    // test code
}
```

**❌ This won't work**

```
import { id } from '@playwright-orchestrator/core/annotations';
test.describe('test', () => {
    test.info().annotations.push(id('#custom_id'));
    // test code
}
```

## Storage Adapters

- file: Basic storage that uses a local file as storage. Created purely for testing, but still may work for someone.
- dynamo-db: Amazon's DynamoDB adapter.
- pg: PostgreSQL adapter.
- mysql: MySQL adapter.
- mongo: MongoDB adapter.
- redis: Redis adapter.

Each adapter is an optional peer dependency — install only what you need.

## 📦 Installation

Requires Node.js 22.8 or newer. Make sure Playwright is installed by following [Playwright's installation guide](https://playwright.dev/docs/intro#installation).

```bash
npm install @playwright-orchestrator/core --save-dev

npm install @playwright-orchestrator/<storage_plugin_name> --save-dev
```

## Why Not Native Sharding?

Playwright's `--shard` pre-assigns tests before execution. Playwright Orchestrator uses a shared queue workers pull from at runtime:

![Timeline](https://github.com/rostmanrk/playwright-orchestrator/raw/main/assets/timeline.png)

| Feature            | Playwright `--shard`       | Playwright Orchestrator                           |
| ------------------ | -------------------------- | ------------------------------------------------- |
| Execution model    | Pre-assigned static shards | Workers pull from shared queue                    |
| Split method       | By test count              | By predicted duration (EMA)                       |
| Dynamic balancing  | No — fixed at run start    | Yes — fast workers pick up more                   |
| Flakiness-aware    | No                         | Yes — flaky tests scheduled first                 |
| Rerun strategy     | Re-run entire shard        | Start a new worker for failed tests only          |
| Persistent history | No                         | Yes — ordering improves over time                 |
| Storage            | None                       | File, PostgreSQL, MySQL, MongoDB, DynamoDB, Redis |

## Batching and Grouping

### Batching

Batching groups multiple tests into a single Playwright process invocation. This reduces per-test overhead and is most effective when individual tests are short and launch time dominates runtime.

**`--batch-mode auto` (default):** Dynamically sizes batches based on remaining work. Uses EMA-estimated total remaining time and test count to compute a duration budget (`T_remaining / √N_remaining`) and a count cap (`⌈√N_remaining⌉`) — whichever is hit first ends the batch. No configuration required.

**`--batch-mode off`:** Each test runs in its own process. Safe for all workloads.

**`--batch-mode time`:** Groups tests until their predicted total duration approximately reaches `--batch-target` seconds. Produces batches of roughly equal wall-clock length — best for even distribution across shards.

**`--batch-mode count`:** Groups exactly `--batch-target` tests per batch. Predictable batch sizes regardless of individual test duration.

### Grouping

**`--grouping test` (default):** Each test is a separate scheduling unit \* each project. Most granular control; recommended for most setups.

**`--grouping project`:** Tests are grouped by Playwright project before scheduling. Uses a less optimized query. Only consider this if your workload has a specific reason to prefer project-level grouping — the default (`test`) is recommended.

### Faster startup with Node's compile cache

The orchestrator enables [Node's compile cache](https://nodejs.org/api/module.html#module-compile-cache) for itself and for every Playwright process it starts, which makes each batch start about 20% faster. By default the cache is kept in the system temp directory, so on CI each job builds it again. To reuse it between jobs, point `NODE_COMPILE_CACHE` at a directory and cache it:

```yaml
- uses: actions/cache@v4
  with:
      path: .cache/node-compile-cache
      key: node-compile-cache-${{ runner.os }}-${{ hashFiles('**/package-lock.json') }}
      restore-keys: node-compile-cache-${{ runner.os }}-
- run: npx playwright-orchestrator run ...
  env:
      NODE_COMPILE_CACHE: .cache/node-compile-cache
```

Node checks each cached entry against its source file, so a stale cache is never used. Set `NODE_DISABLE_COMPILE_CACHE=1` to turn it off.

## ⚙️ Commands and Options

### `init`

Seeds data storage with necessary tables and initial configuration.
No additional options.

### `create`

Creates and configures a new test run. Outputs created run ID. Supports most of [playwright's options](https://playwright.dev/docs/test-cli#reference).

| Option             | Description                                                                                                                          | Type                           | Default | Required?                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ | ------- | -------------------------------------------- |
| `--history-window` | Count of runs history kept and window for average duration. More [here](#how-it-works)                                               | `number`                       | `10`    | no                                           |
| `--batch-mode`     | Batch grouping mode. `off` runs each test in its own process                                                                         | `auto \| off \| time \| count` | `auto`  | no                                           |
| `--batch-target`   | Batch size: seconds (time mode) or test count (count mode)                                                                           | `number`                       | -       | yes when `--batch-mode` is `time` or `count` |
| `--grouping`       | How tests are grouped. Experiment on your workload, but per project query is less optimized, using default behaviour is recommended. | `test \| project`              | `test`  | no                                           |

### `run`

Starts a test shard for the provided test run. If used with a finished run, it will only start failed tests.

A repeat run also picks up tests that a shard claimed but never saved a result for, e.g. because the shard was killed (OOM, evicted pod, lost node). A running shard sends a heartbeat every `--heartbeat-interval`, and counts as dead once `--heartbeat-timeout` has passed since its last one. Tests claimed by a dead shard are queued again, and so are tests claimed under the repeat shard's own id, which come from an earlier process with that id. Tests claimed by a shard that is still alive are left to it.

Command generate blob reports into `--output` directory. To merge it use [Playwright's Merge-reports CLI](https://playwright.dev/docs/test-sharding#merge-reports-cli)

| Option                   | Description                                                                                                                                                       | Type     | Default        | Required? |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------- | --------- |
| `--run-id`               | Run ID generated by `create` command                                                                                                                              | `string` | -              | yes       |
| `-o, --output`           | Directory for artifacts produced by tests                                                                                                                         | `string` | `blob-reports` | no        |
| `--shard-id`             | Identifier for this shard instance (alphanumeric, hyphens, underscores only). Used to track per-shard start/finish times in reports. Defaults to a random UUID v7 | `string` | auto           | no        |
| `--fail-on-test-failure` | Exit with code `1` if at least one test failed                                                                                                                    | -        | -              | no        |
| `--heartbeat-interval`   | Seconds between heartbeats, which tell a repeat run this shard is alive. At most half of `--heartbeat-timeout`                                                    | `number` | `15`           | no        |
| `--heartbeat-timeout`    | Seconds a shard counts as alive after its last heartbeat. After that a repeat run assumes it died and runs the tests it claimed again                             | `number` | `60`           | no        |

### `create-report`

Generates report for provided test run id.

| Option                   | Description                                    | Type              | Default | Required? |
| ------------------------ | ---------------------------------------------- | ----------------- | ------- | --------- |
| `--run-id`               | Run ID generated by `create` command           | `string`          | -       | yes       |
| `--reporter`             | Type of reporter                               | `'json' \| 'gha'` | `json`  | no        |
| `--fail-on-test-failure` | Exit with code `1` if at least one test failed | -                 | -       | no        |

![Example](https://github.com/rostmanrk/playwright-orchestrator/raw/main/assets/report-example.png)

The report includes a **shard summary** table showing each shard's start time, finish time, duration, and the discrepancy between the fastest and slowest shard — useful for identifying load imbalance.

## ⚙️ Subcommands and Options

Each command has corresponding subcommands for installed storages.

**Each storage option can be parsed from env variable**. For example, `table-name-prefix` -> TABLE_NAME_PREFIX.

### `file`

Use as a storage locally created file

| Option        | Description                      | Type     | Default   | Required? |
| ------------- | -------------------------------- | -------- | --------- | --------- |
| `--directory` | Directory to store test run data | `string` | test-runs | no        |

### `dynamo-db`

Use Amazon's DynamoDB as storage. Credentials are taken from AWS profile

| Option                | Description           | Type     | Default                   | Required? |
| --------------------- | --------------------- | -------- | ------------------------- | --------- |
| `--table-name-prefix` | Table(s) name prefix  | `string` | 'playwright-orchestrator' | no        |
| `--ttl`               | TTL in days           | `number` | 30                        | no        |
| `--endpoint-url`      | DynamoDB endpoint URL | `string` | -                         | no        |

### `pg`

Use PostgreSQL as storage.

| Option                | Description          | Type     | Default                   | Required? |
| --------------------- | -------------------- | -------- | ------------------------- | --------- |
| `--connection-string` | Connection string    | `string` | -                         | yes       |
| `--table-name-prefix` | Table(s) name prefix | `string` | 'playwright-orchestrator' | no        |
| `--ssl-ca `           | SSL CA               | `string` | -                         | no        |
| `--ssl-cert `         | SSL certificate      | `string` | -                         | no        |
| `--ssl-key `          | SSL key              | `string` | -                         | no        |

### `mysql`

Use MySQL as storage.

| Option                            | Description                                  | Type     | Default                   | Required? |
| --------------------------------- | -------------------------------------------- | -------- | ------------------------- | --------- |
| `--connection-string`             | Connection string                            | `string` | -                         | yes       |
| `--table-name-prefix`             | Table(s) name prefix                         | `string` | 'playwright-orchestrator' | no        |
| `--ssl-profile `                  | The SSL profile overrides other SSL options. | `string` | -                         | no        |
| `--ssl-ca`                        | SSL CA                                       | `string` | -                         | no        |
| `--ssl-cert`                      | SSL certificate                              | `string` | -                         | no        |
| `--ssl-key`                       | SSL key                                      | `string` | -                         | no        |
| `--ssl-passphrase`                | SSL passphrase                               | `string` | -                         | no        |
| `--ssl-reject-unauthorized`       | SSL reject unauthorized                      | -        | -                         | no        |
| `--ssl-verify-server-certificate` | SSL verify server certificate                | -        | -                         | no        |

### `redis`

Use Redis as storage.

| Option                | Description         | Type     | Default | Required? |
| --------------------- | ------------------- | -------- | ------- | --------- |
| `--connection-string` | Connection string   | `string` | -       | yes       |
| `--name-prefix`       | Records name prefix | `string` | `'pw'`  | no        |
| `--ttl`               | TTL in days         | `number` | 30      | no        |

### `mongo`

Use MongoDB as storage.

| Option                             | Description                           | Type     | Default                   | Required? |
| ---------------------------------- | ------------------------------------- | -------- | ------------------------- | --------- |
| `--connection-string`              | Connection string                     | `string` | -                         | yes       |
| `--db`                             | Database name                         | `string` | -                         | yes       |
| `--collection-name-prefix`         | Table(s) name prefix                  | `string` | 'playwright-orchestrator' | no        |
| `--tls`                            | Enable TLS                            | -        | -                         | no        |
| `--tls-ca`                         | SSL CA                                | `string` | -                         | no        |
| `--tls-key`                        | SSL key                               | `string` | -                         | no        |
| `--tls-key-password`               | SSL key password                      | `string` | -                         | no        |
| `--tls-passphrase`                 | SSL passphrase                        | `string` | -                         | no        |
| `--tls-allow-invalid-certificates` | Allow invalid certificates            | -        | -                         | no        |
| `--tls-allow-invalid-hostnames`    | Allow invalid hostnames               | -        | -                         | no        |
| `--tls-insecure`                   | Allow insecure                        | -        | -                         | no        |
| `--debug`                          | Add extra fields for some collections | `string` | -                         | no        |

## 🔄 Migration Guide

### Upgrading to v1.6

**All SQL storage adapters (`pg`, `mysql`) require re-running `init` to apply schema updates** (add parametrize tests support, grep based filtering)

### Upgrading to v1.4

**All SQL storage adapters (`pg`, `mysql`) require re-running `init` to apply schema updates** (adds the `shards` column to the test runs table).

### Upgrading to v1.3

**SQL storage adapters (`pg`, `mysql`) require re-running `init` to apply schema updates.**

### v1.3.3 Updates

`webServer` is now fully supported.
`repeatEach` is now properly handled: status is considered as `Passed` when any of the repeats is successful.

### v1.4.1 Updates

`globalSetup`, `globalTeardown`, and `dependencies` are now fully supported. Be aware that `globalSetup`/`globalTeardown` run once per shard - a dedicated setup/teardown step is preferred. Report any anomalies as an issue.

## Adding new adapter

If you need specific adapters create an issue, I will implement once I have time. Or you are welcome to contribute.

## 💻 Development

Make sure podman and compose is installed. They used for tests and local development.

Build with `pnpm build` or use `pnpm watch`.

See packages.json .scripts section for more commands.

## Contributing

Issues and pull requests are welcome. If something doesn't work as expected, please [open an issue](https://github.com/rostmanrk/playwright-orchestrator/issues).

The best way to support this project is to star it on GitHub and share it with your colleagues or the community.

## 🔮 Future plans/ideas

- ⬜ Create Documentation site.

## ⚖️ License

Licensed under the Apache License 2.0. See LICENSE.md for details.
