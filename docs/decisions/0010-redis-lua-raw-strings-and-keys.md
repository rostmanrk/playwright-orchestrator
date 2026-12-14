---
description: 'Redis Lua scripts store raw strings and receive every key they touch explicitly.'
---

# 0010. Redis Lua scripts: raw strings and explicit keys

Status: Accepted

Date: 2026-03-07

## Context

Claiming a test in Redis has several steps: pop from a queue list, record the claim, and move on to another project's queue when the first is empty. Another shard can run the same steps at once, so they must be atomic. The adapter uses Lua scripts (`EVAL`) for this. It has used Lua since its first version (commit 7264f06).

Three problems with the scripts were found later:

- Redis Lua has `cjson`, but it does not round-trip JSON faithfully. Decoding and re-encoding turns an empty array into an object. Test items carry arrays that can be empty. The remaining counters were first stored inside the config JSON (commit c03d8f2). Commit ff80ed0 moved them to plain string keys, and its code comment names this `cjson` problem as the reason.
- The project queue keys were passed to the claim script in `ARGV`. Redis ACLs and proxies only see the keys listed in `KEYS`, so commit 379f808 moved them there.
- A repeat run appended every saved report to a list, so a re-run test appeared twice, once with the old failure. `create-report --fail-on-test-failure` then failed even when the re-run passed (commit 8c3a826).

## Decision

[redis-shard-handler.ts](../../packages/redis/src/redis-shard-handler.ts) and [redis-report-reader.ts](../../packages/redis/src/redis-report-reader.ts) follow these rules:

- Every key a script reads or writes is in `KEYS`, including the claimed hash, the claimed-shard hash and every project queue. `ARGV` holds only values (the TTL, the shard ID).
- Items stay raw strings. A script pops an item, may `cjson.decode` it to read a field (the test ID, the `ema`), and stores or returns the original string. It never stores a re-encoded value.
- The remaining counters are plain string keys (`remainingCount`, `remainingTime`) and not fields of the config JSON, so no script rewrites the config.
- The `Finished` to `RepeatRun` change is one script with a compare-and-set on the status key. Only the shard that sees `Finished` and writes `RepeatRun` moves the failed list into the queue and resets the counters, and only that shard then re-queues abandoned tests ([0006](0006-claims-and-heartbeat-dead-shard-detection.md)). Other shards that start at the same moment skip it.
- `aliveUntil` lives in its own `:heartbeats` hash, and `requeueAbandonedTests` merges it into the shard records when it needs them, so a heartbeat is one `HSET` and does not rewrite the shard JSON.
- Reports are stored in a hash keyed by test ID (`:reports`), so a repeat run replaces the earlier result. `getReportData` reads the hash and falls back to the old `:report` list when the hash is empty, so runs saved by older versions can still be reported.

## Consequences

- Popping a test and recording its claim is one atomic step, so two shards cannot receive the same test.
- A script that decodes and re-encodes an item or the config is a bug, even if a test with non-empty arrays passes. Keep new state in separate keys.
- The counter decrement is a separate command after the claim script, so the counters can lag behind the queue for a moment. The auto batch mode treats them as an estimate ([0016](0016-auto-batch-mode.md)).
- See the Redis section of [adapters.md](../architecture/adapters.md).
