---
description: "A run can only be resumed by the CLI version that created it, so run data can change shape without migrations. SQL schema changes still need one."
---

# 0013. Runs are resumable only by the same version

Status: Accepted

Date: 2026-03-20

## Context

A test run lives in storage between commands. `create` writes it on one machine, and many `run` shards, a `create-report` command and repeat runs read and write it later, on other machines. The data in storage has a shape: the config, the queued items with `TestItem.meta`, the shard records, the history.

That shape changes between releases. If every version had to read what every earlier version wrote, each change to `meta`, to the claim fields ([0006](0006-claims-and-heartbeat-dead-shard-detection.md)) or to the counters ([0016](0016-auto-batch-mode.md)) would need a compatibility path in six adapters, and the adapters must stay identical in behaviour ([adapters.md](../architecture/adapters.md)).

## Decision

`create` stores the CLI version in the run config (`version: cliVersion` in [base-test-run-creator.ts](../../packages/core/src/adapters/base-test-run-creator.ts)). `TestRunner.runTests` in [test-runner.ts](../../packages/core/src/runner/test-runner.ts) compares it with the running CLI's version (`config.version !== cliVersion`) right after `startShard` returns the config.

The comparison is exact, so a patch release also counts as different. On a mismatch the runner prints that all machines must use the same version of Playwright Orchestrator, sets `process.exitCode = 1` and stops. It returns before the heartbeat starts and before `finishShard`, so the shard that stopped is not marked finished. The check was introduced in commit 98013ab.

This is the rule that makes two other rules hold:

- The shape of `TestItem.meta` may change freely, as may the shape of other data in a run. The JSON is stored as is in every backend, and the SQL queries filter on `meta->projects`, but no run is resumed by a version that did not write it. A change needs no migration of existing runs.
- Persistent schema is different. The SQL tables (`pg`, `mysql`) are shared by all runs and are created by `init`, which also runs migrations ([pg-initializer.ts](../../packages/pg/src/pg-initializer.ts), [mysql-initializer.ts](../../packages/mysql/src/mysql-initializer.ts)). A change of the SQL schema therefore needs a migration in the initializer, and an "Upgrading to vX" entry in the [Migration guide](../guide/migration.md) that tells users to re-run `init`. The existing entries (v1.3, v1.4, v1.6) all say this.

## Consequences

- Upgrading the CLI in the middle of a run fails the shards that start afterwards, with a clear message. Finish the run or create a new one.
- A repeat run (`run` on a finished run) must use the same version as the run's `create`.
- Only `run` enforces the check. `create-report` does not compare versions.
- Data that outlives a run needs more care than the run itself: the test history and EMA values, and the SQL schema. The redis reader's fallback to the older `:report` list ([0010](0010-redis-lua-raw-strings-and-keys.md)) is an example of code that reads older data.
- A feature that needs to resume a run across versions would have to supersede this ADR.
