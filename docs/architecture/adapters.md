---
description: 'The adapter interfaces and how each storage backend (file, pg, mysql, mongo, dynamo-db, redis) implements them.'
---

# Adapters

An adapter is a storage backend for the queue, the claims, the results, the shards and the per-test history. The core knows only the interfaces below. Six packages implement them: `file`, `pg`, `mysql`, `mongo`, `dynamo-db` and `redis`. Connection options for each are in the user guide under [Storage adapters](../guide/adapters.md).

## Interfaces

Defined in [packages/core/src/adapters](../../packages/core/src/adapters) and [types/adapters.ts](../../packages/core/src/types/adapters.ts).

| Interface                                                          | Used by         | Responsibility                                                                                                                              |
| ------------------------------------------------------------------ | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| [Initializer](../../packages/core/src/adapters/initializer.ts)     | `init`          | Creates tables, collections or directories and migrates old schemas. Idempotent                                                             |
| [TestRunStore](../../packages/core/src/adapters/test-run-store.ts) | `create`        | `loadTestHistories` (creating empty ones for new tests) and `saveRun` (run, queue, counters)                                                |
| [ShardHandler](../../packages/core/src/adapters/shard-handler.ts)  | `run`           | `startShard`, `finishShard`, `heartbeat`, `claimNextTest`, `getRemainingCounters` and `recordTestResult` (save a result, release its claim) |
| [ReportReader](../../packages/core/src/adapters/report-reader.ts)  | `create-report` | `getReportData`                                                                                                                             |

Core holds the logic that must not differ between backends:

- [TestRunCreator](../../packages/core/src/adapters/test-run-creator.ts) does everything in `create` except storage, which it reaches through the adapter's `TestRunStore`. See [scheduling.md](scheduling.md).
- [result-recording.ts](../../packages/core/src/adapters/result-recording.ts) computes the new EMA, the history and the report row. See [Result recording](#result-recording).

Each adapter package exports `register(container, options)` and `createOptions(command)`. Dead shard logic is shared: adapters call `getAliveUntil` and `getDeadShardIds` from [claim.ts](../../packages/core/src/helpers/claim.ts), and must not reimplement it. See [shard-lifecycle.md](shard-lifecycle.md).

## Result recording

[result-recording.ts](../../packages/core/src/adapters/result-recording.ts) owns the rules for a saved result: the new EMA, trimming the history to `historyWindow`, the fail count, the last success and the report row. An adapter's `ShardHandler` implements `recordTestResult(test, record)` and only moves data:

- In one atomic step it loads the test history (`EMPTY_TEST_HISTORY` when the test has none), calls `record`, stores the returned history and report row, and releases the test's claim. Each backend makes the step atomic its own way: a transaction with a row lock, a version check, `WATCH`/`MULTI`, or a file lock.
- `record` is pure, so an adapter that retries after a write conflict calls it again with the history it reloaded.
- The EMA is read inside the same step, so two runs saving the same test do not lose an update.
- The result's `updated` time comes from the host clock in core, not from the database.

## All adapters must behave the same

A change to `ShardHandler`, `ReportReader` or `TestRunStore` behavior has to be made in all six adapters. Two suites check that they agree:

- The **contract suite** in [storage-contract/](../../tests/utils/storage-contract/) calls the interfaces directly and states the behavior as named cases: claiming, counters, repeat runs, abandoned claims, history and the report. Add a case to the file for its area (claiming, repeat run, or results and report) for any behavior the adapters must share.
- The **e2e suite** in [storage-suite.ts](../../tests/utils/storage-suite.ts) runs `create`, `run` and `create-report` through the CLI and compares reports with snapshots in [tests/**snapshots**](../../tests/__snapshots__). The snapshots are shared, so any difference between two adapters fails a test.

`getReportData` returns one row for each test with a saved result, and none for tests still queued or claimed. A test that never passed has no `lastSuccessfulRunTimestamp`.

`TestItem.meta` ([types/adapters.ts](../../packages/core/src/types/adapters.ts)) is stored as JSON in every backend. The SQL adapters filter on `meta->projects` when `claimNextTest` is given a project, and every adapter stores `meta.shardId` when it claims a test. The shape of `meta` can change, because a run can only be resumed by the CLI version that created it ([ADR 0013](../decisions/0013-runs-resumable-only-by-same-version.md)).

Every adapter keeps the same state: the queue, the claimed tests, the results, the shards with `aliveUntil`, the counters `remainingCount` and `remainingTime`, and the per-test history with its EMA.

## file

Code: [packages/file/src](../../packages/file/src). Meant for tests and small setups. Per run it writes files in the chosen directory ([file-paths.ts](../../packages/file/src/file-paths.ts)):

| File                   | Content                                                         |
| ---------------------- | --------------------------------------------------------------- |
| `{runId}.queue.json`   | Pending tests                                                   |
| `{runId}.config.json`  | Run config, status, shards, counters                            |
| `{runId}.claimed.json` | Claimed tests without a result, by test ID, with `meta.shardId` |
| `{runId}.results.json` | Saved results                                                   |
| `tests.history.json`   | EMA and history for every test, shared by all runs              |

Details that matter when changing it ([file-store.ts](../../packages/file/src/file-store.ts), [file-utils.ts](../../packages/file/src/file-utils.ts), [file-shard-handler.ts](../../packages/file/src/file-shard-handler.ts)):

- **`FileStore`** is the only access to the files. `withRunFiles(runId, names, action)` takes the locks of `names` in the lock order below and gives the claimed file only when the queue lock is among them; `withHistory` takes the history lock alone and creates the file when missing; `createRun` writes a new run's files. A write is atomic and happens when it is called, so the caller keeps the write order. Do not nest two calls: that bypasses the lock order.

- **Lock order** is queue file, then config file, then results file. Never take the queue lock while holding the config lock, or two shards can deadlock. The claimed file is guarded by the queue lock. `startShard` takes queue, config and results in that order. `claimNextTest` holds queue and config for the whole claim. Saving a result takes the history, results and queue locks one at a time, never nested. `create` adds new tests to the history file under the history lock, which it holds alone; without it a `create` could write back a copy that misses a result saved meanwhile, and on Windows its rename fails while another process has the file open.
- **`withLock`** retries every 50 to 100 ms for 200 retries, which spans about 20 seconds. That is longer than the 10 seconds after which `proper-lockfile` treats a lock as stale, so a lock left by a crashed process is eventually taken over. The library default backoff starts at 1 second and doubles, which made shards wait for seconds on locks held for milliseconds.
- **Atomic writes** (`writeFileAtomic`): write a temp file in the same directory, `fsync` it, rename it over the target, then `fsync` the directory. The directory sync is skipped on Windows, which cannot open a directory. Readers never see a partial file and a crash never leaves a truncated one. See [ADR 0009](../decisions/0009-file-adapter-locking-and-atomic-writes.md).
- **Claim ordering.** `claimNextTest` writes the claimed file first and the queue second. `recordTestResult` writes the result first and removes the claim last. A crash between the steps leaves a test in both places (claimed and queued, or claimed and with a result). The repeat run skips a claimed test that is already queued or has a result.
- **Queue order.** `saveRun` stores the tests reversed, so the array is ascending by `ema` and the next test is taken from the end. A repeat run rewrites the queue sorted by descending `order`, so the end is still the next test. Given a project, `claimNextTest` takes the last test that has the project.
- A run created before claims were recorded has no claimed file, and `FileStore` reads that as no claims.

## redis

Code: [packages/redis/src](../../packages/redis/src). Every key is named in [redis-keys.ts](../../packages/redis/src/redis-keys.ts). Keys are `{prefix}:{TR|T|TI}:...`: `TR` for run data (`config`, `status`, `updated`, `shards`, `heartbeats`, `remainingCount`, `remainingTime`, `reports`), `T` for the queue (`queue`, or `queue:{project}` with project grouping, plus `failed`, `claimed` and `claimed:shard`) and `TI` for the history of a test.

- Claiming is a Lua script that pops the head of the queue and records the claim in the `claimed` hash and the `claimed:shard` hash in the same call. Without a project it pops the main queue first, and when that is empty takes from the longest per-project queue (`queue:{project}`); with one it pops only that project's queue. The script gets every queue key in `KEYS`, so the handler keeps the run's project names, which `startShard` loads with the config.
- **Raw strings.** The script keeps items as the raw strings it popped. Decoding and re-encoding with `cjson` turns empty arrays into objects and corrupts them. For the same reason the counters are plain string keys and not fields of the config JSON. [ADR 0010](../decisions/0010-redis-lua-raw-strings-and-keys.md).
- **Keys in `KEYS`.** Every key a script reads or writes is passed in `KEYS`, not built inside the script, so ACLs and proxies can see them.
- **Repeat run.** The `Finished` to `RepeatRun` transition is an atomic compare-and-set in a script. The same script moves the `failed` list and the abandoned claims back to the main queue key and adds them to the counters. The dead shard IDs are read before the script runs.
- **`aliveUntil` is in its own hash** (`heartbeats`), so a heartbeat is one `HSET` and does not rewrite the shard JSON. It is merged into the shards when dead shards are computed.
- **Recording a result** runs on an isolated connection (`executeIsolated`): `WATCH` the test's `history` and `ema` keys, read them, let core apply the result, then one `MULTI` rewrites the history, sets `ema` and `fails` (which `create` reads), stores the report, releases the claim and, for a failed test, pushes it to `failed`. `EXEC` fails with `WatchError` if another run changed the history meanwhile, and the adapter retries. A script cannot do this, because core applies the result in JavaScript.
- **Results are keyed by test** in the `reports` hash, so a repeat run replaces the earlier result of a test. Older runs stored results in a list (`report`), and `getReportData` still reads it when the hash is empty.
- Every key has a TTL (`--ttl` in days).
- [RedisConnection](../../packages/redis/src/redis-connection.ts) attaches an `error` listener, see below.

## dynamo-db

Code: [packages/dynamo-db/src](../../packages/dynamo-db/src). One table, `{prefix}-tests`, with partition key `pk` and sort key `sk` ([constants.ts](../../packages/dynamo-db/src/constants.ts)).

- The run item is `pk = runId, sk = 0`: config, status, shards, counters (in `cfg`). A test's history item is `pk = testId, sk = 0`.
- Each test of a run is an item with `pk = runId` and `sk = order + status offset`. The status is a numeric range of the sort key: pending `0`, running `100,000,000`, succeeded `200,000,000`, failed `300,000,000`. Querying a range with `Limit: 1` returns the next test in order.
- **Claim** moves the item from the pending to the running range with a transaction (delete plus put, with `meta.shardId`). The delete is conditional, so if another shard moved it first, the transaction fails and the shard queries again.
- **Recording a result** reads the test's history item, lets core apply the result, then writes one transaction: update the history item if its version counter is unchanged (or put it if it was missing), delete the running item (the claim ends), and put the item in the succeeded or failed range with the report as is. A conflict cancels the transaction, and the adapter reads again and retries, up to 6 attempts.
- **Repeat run.** The status change from finished to repeat is a conditional update, so one shard wins. It moves failed items to pending, queries the running range for items whose `meta.shardId` is a dead shard and moves them back with the same conditional move, which is skipped if a result was saved meanwhile.
- **Shard and heartbeat.** The shard is created with `if_not_exists`, and `aliveUntil` is set by a separate update. DynamoDB rejects setting a map entry and a field inside it in one expression.
- Field names are shortened (`Fields` enum) to save item size. Items have a TTL in days (`getTtl`).
- `claimNextTest` with a project filters on `m.projects = [project]` with a paginated query.

## pg and mysql

Code: [packages/pg/src](../../packages/pg/src) and [packages/mysql/src](../../packages/mysql/src). They share a design.

- Tables with the prefix: `test_runs` (id, status, `config` JSON with the counters, `shards` JSON), `tests` (`run_id`, `order_num`, `status`, `test_id`, `timeout`, `ema`, `meta` JSON, `report` JSON) and the history tables (`test_info` and `test_info_history` for pg, `tests_info` and `tests_info_history` for mysql).
- **Transactions** go through the pool's `transaction(work)` ([PgPool](../../packages/pg/src/pg-pool.ts), [MySQLPool](../../packages/mysql/src/mysql-pool.ts)): it commits when `work` returns and rolls back when it throws. When the rollback fails it throws the original error and drops the connection instead of returning it to the pool. A mysql transaction that InnoDB aborts as a deadlock victim runs again, so its `work` must be safe to repeat; `{ readCommitted: true }` runs it at `READ COMMITTED`.
- A test's `status` column is `TestStatus`: ready, ongoing, failed or passed. **Claim** selects the lowest `order_num` that is ready, with `FOR UPDATE SKIP LOCKED`, and updates it to ongoing in the same transaction, setting `meta.shardId` and decrementing the counters. The project filter is `meta->'projects' @>` in pg and `JSON_CONTAINS(JSON_EXTRACT(meta, '$.projects'), ...)` in mysql.
- **`startShard`** locks the run row with `FOR UPDATE`, which makes the repeat transition atomic. For a finished run it sets ongoing tests of dead shards back to ready, sets failed tests to ready, recomputes the counters with `COUNT` and `SUM(ema)`, and updates the run status. It then upserts the shard with a new `aliveUntil`.
- The heartbeat is a single `jsonb_set` or `JSON_SET` on `shards`.
- **Recording a result** runs in one transaction: it locks the `test_info` row with `FOR UPDATE`, rewrites the test's history rows with the history core returns, and writes the report row. In pg `test_info.name` has no unique constraint, so inserting a `test_info` row takes a transaction-scoped advisory lock keyed by table and test name, then checks again ([test-info-inserts.ts](../../packages/pg/src/test-info-inserts.ts)). `create` inserts only missing names, in transactions of at most 500 names locked in key order: advisory locks use the shared lock table, which one transaction locking thousands of names could exhaust. mysql has a unique index on `name` and inserts missing rows with `INSERT IGNORE`; `create` inserts only the missing names, sorted, in transactions of at most 500 names at `READ COMMITTED`, because an `INSERT … SELECT` that reads `tests_info` takes gap locks that deadlock two `create`s adding the same new test. Recording runs at `READ COMMITTED`, so the history read after waiting for the row lock sees the other save's commit (`REPEATABLE READ` would read the snapshot from before the wait), and it locks the row and deletes history rows by primary key only: InnoDB takes gap locks on secondary indexes, which deadlock parallel saves of different tests.
- **Migrations live in the initializer** ([pg-initializer.ts](../../packages/pg/src/pg-initializer.ts), [mysql-initializer.ts](../../packages/mysql/src/mysql-initializer.ts)). They add columns and move data when a column is missing, and run each time `init` runs. A schema change needs a migration there and an "Upgrading to vX" entry in the [Migration guide](../guide/migration.md) telling users to re-run `init`.
- **Error listeners.** [PgPool](../../packages/pg/src/pg-pool.ts) listens for `error` on the pool and on each connected client. Without a listener Node treats a socket error as uncaught and exits. The pool drops the broken connection and opens a new one, so logging is enough. See [ADR 0011](../decisions/0011-error-listeners-on-db-clients.md). The mysql pool has no such listener.

## mongo

Code: [packages/mongo/src](../../packages/mongo/src). Three collections with the prefix: `test_runs`, `tests` and `tests_info`. The `tests` collection has an index on `status`.

- A test document's `_id` is a binary value: the 16 bytes of the run ID followed by 2 bytes of `order` ([helpers.ts](../../packages/mongo/src/helpers.ts)). A range query on `_id` selects all tests of a run, and `order` must stay below 65,535 (`MAX_ORDER`), which limits the number of tests in one run.
- **Claim** is `findOneAndUpdate` on the run's `_id` range with `status` ready (and `meta.projects` equal to the project when `claimNextTest` is given one). It sets `status` to ongoing and `meta.shardId`, then decrements the counters on the run document with `$inc`. The query has no sort.
- **`startShard`** is one `findOneAndUpdate` with an update pipeline. It sets the run status (`Created` or `Run` becomes `Run`, anything else `RepeatRun`), merges the shard record with the new `aliveUntil` and returns the document as it was before. Because the returned status is the previous one, only the shard that sees `Finished` runs the repeat steps. Those set ongoing tests of dead shards (`meta.shardId $in`) and failed tests to ready, then recompute the counters with an aggregation.
- The heartbeat sets `shards.{shardId}.aliveUntil`.
- **Recording a result** is a compare-and-set on the test's `tests_info` document: read it, let core apply the result, then update it only if its `version` is unchanged (or insert it if it was missing), and retry on a conflict. Mongo has no transactions without a replica set, so the report is written to the test document afterwards, with `ignoreUndefined` so a missing last success is not stored as `null`. The report lists every test document that has a `report`, so a failed test keeps its row during a repeat run.

## Adding a storage adapter

1. Create `packages/{name}/` with its own `package.json`. [packages/file](../../packages/file) is the simplest example.
2. Implement `Initializer`, `TestRunStore`, `ShardHandler` and `ReportReader`. Implement `recordTestResult` as one atomic read-modify-write of the test history. Use `getAliveUntil` and `getDeadShardIds` from core. Make claims atomic, and make the finished to repeat transition happen once.
3. Export `register(container, options)` and `createOptions(command)`. Attach error listeners to long-lived clients, and close them in a `@preDestroy` hook.
4. Add the package name to [plugins-list.ts](../../packages/core/src/plugins-list.ts), an e2e test in [tests/e2e](../../tests/e2e) that uses the shared storage suite, and a job in `.github/workflows/pr.yml`.
   Release it with the other packages: add its `package.json` to `extra-files` in [release-please-config.json](../../release-please-config.json), and add it to `peerDependencies` (`workspace:^`, optional) in core's `package.json`.
5. Run the new adapter's e2e test and check that it passes the contract suite and produces the existing shared snapshots.
