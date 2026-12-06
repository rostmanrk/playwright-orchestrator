---
description: 'The six storage adapters (file, DynamoDB, PostgreSQL, MySQL, Redis, MongoDB), how to pick one, and how options are passed.'
---

# Storage adapters

Every shard of a run reads and writes the same storage: the queue, the claims, the results and the test history. Pick the backend you already run. Each adapter is an optional peer dependency — install only what you need.

| Adapter                       | Package                              | Good for                                              |
| ----------------------------- | ------------------------------------ | ----------------------------------------------------- |
| [file](./adapters/file.md)            | `@playwright-orchestrator/file`      | Local runs and tests. Shards must share a filesystem. |
| [dynamo-db](./adapters/dynamo-db.md)  | `@playwright-orchestrator/dynamo-db` | AWS, no server to run.                                |
| [pg](./adapters/pg.md)                | `@playwright-orchestrator/pg`        | PostgreSQL.                                           |
| [mysql](./adapters/mysql.md)          | `@playwright-orchestrator/mysql`     | MySQL.                                                |
| [redis](./adapters/redis.md)          | `@playwright-orchestrator/redis`     | Redis. Run data expires after a TTL.                  |
| [mongo](./adapters/mongo.md)          | `@playwright-orchestrator/mongo`     | MongoDB.                                              |

## Subcommands and options

Each command (`init`, `create`, `run`, `create-report`) has a subcommand per installed adapter, for example `run pg`. The adapter's options go after the subcommand. See [Commands and options](./cli.md) for the command options.

**Most storage options can also be set with an environment variable**, for example `--table-name-prefix` with `TABLE_NAME_PREFIX`. Each adapter page lists the variable for every option. Options without one (such as DynamoDB's `--endpoint-url`) can only be passed on the command line.

## Adding new adapter

If you need specific adapters create an issue, I will implement once I have time. Or you are welcome to contribute: the [adapters architecture page](../architecture/adapters.md) explains the interfaces an adapter implements.
