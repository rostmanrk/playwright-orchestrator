---
description: "Database clients get error listeners so errors the client handles itself do not become uncaught exceptions."
---

# 0011. Error listeners on database clients

Status: Accepted

Date: 2026-11-19

## Context

In Node.js an `EventEmitter` that emits `'error'` with no listener throws the error. When the emitter is a socket and the emit happens outside any call stack the program can catch, the error is uncaught and the process exits.

Database clients emit connection errors this way. A server restart, a failover or a dropped connection produces an `'error'` event on the client object. Two of the clients used here also recover on their own:

- node-redis reconnects by itself and queues commands in the meantime.
- `pg` re-emits errors from idle connections on the pool, and the pool drops the broken connection and opens a new one when it is needed. A connection taken with `pool.connect()` emits errors on itself, and the query that was running on it already rejects with the error.

Without listeners, a Redis restart or a dropped Postgres connection killed the shard even though the client would have recovered. Commits f458860 (redis) and f949192 (pg) record this.

A shard is a long-running process that holds claimed tests. Exiting on a connection blip also loses the work of the batch in progress, and recovery then depends on the heartbeat timeout ([0006](0006-claims-and-heartbeat-dead-shard-detection.md)).

## Decision

The classes that own the client attach `'error'` listeners at construction.

- [RedisConnection](../../packages/redis/src/redis-connection.ts) listens on the client and logs `Redis connection error: <message>` to stderr. Logging is enough, since the client reconnects on its own.
- [PgPool](../../packages/pg/src/pg-pool.ts) does two things:
    - It listens for `'error'` on the pool, which receives errors from idle connections, and logs `Postgres connection error: <message>`.
    - On every `'connect'` it adds an empty `'error'` listener to the new client. A connection in use emits on itself, and the query that is running on it rejects with the same error, so the caller already sees it.

The listeners do not retry, reconnect or exit. They exist so that an error that the client handles itself does not become an uncaught exception. Real failures still surface through the rejected queries and commands, and the command handler writes them to the error log ([0015](0015-private-complete-error-logs.md)).

## Consequences

- A short outage shows up as a log line and, for commands issued during it, as a rejected call or a delayed one, and no longer as a dead shard.
- An error that arrives with no operation in flight is only logged. If a client fails in a way it cannot recover from, the next command fails visibly.
- Current state of the other adapters: the MySQL pool ([mysql-pool.ts](../../packages/mysql/src/mysql-pool.ts)), the MongoDB connection and the DynamoDB connection do not attach an `'error'` listener. This decision has been applied to pg and redis only. The file adapter has no connection.
- A new adapter that uses a socket-based client has to check whether its client emits `'error'` and attach a listener.
- Tests: [pg-pool.test.ts](../../tests/unit/pg-pool.test.ts) and [redis-connection.test.ts](../../tests/unit/redis-connection.test.ts).
- See the pg section of [adapters.md](../architecture/adapters.md).
