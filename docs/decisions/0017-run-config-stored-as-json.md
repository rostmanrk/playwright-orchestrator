---
description: "The run config, counters included, is one JSON value in every backend, SQL too, so its fields change without a schema migration."
---

# 0017. The run config is stored as JSON and holds the counters

Status: Accepted

Date: 2026-12-07

## Context

The run config (`TestRunConfig`) holds the Playwright config, the CLI options and args, the CLI version and the remaining counters (`remainingCount`, `remainingTime`, [0016](0016-auto-batch-mode.md)). Some of its fields are run-time state, not user config. An architecture review suggested moving the counters to their own fields or columns, and giving the SQL backends typed columns.

## Decision

- Every backend stores the run config as one JSON value: the `config` column in `pg` (JSONB) and `mysql` (JSON), a field of the run document in `mongo`, `dynamo-db` and `file`, and the `config` key in `redis`. Only the baseline fields (`id`, `status`, `updated`, `shards`) get their own columns.
- The counters live in the run config. `create` sets them once in [base-test-run-creator.ts](../../packages/core/src/adapters/base-test-run-creator.ts), and a claim decrements them in place (`jsonb_set`, `JSON_SET`, `$inc`, an update expression, the locked file).
- `redis` is the exception: the counters are separate keys, so no Lua script rewrites the config JSON ([0010](0010-redis-lua-raw-strings-and-keys.md)).

## Consequences

- A field can be added to the run config, or removed from it, without a migration or a re-run of `init`. Each run stores the CLI version that created it, and only that version can run it ([0013](0013-runs-resumable-only-by-same-version.md)), so old runs never need to be read in a new shape.
- SQL updates to the counters cast through text (`::text::jsonb`) instead of updating a typed column.
- The counters appear in the config of the report. `redis` reports them as 0.
