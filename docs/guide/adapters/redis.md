---
description: 'The Redis storage adapter: connection string, key prefix, and the TTL after which run data and history expire.'
---

# Redis (`redis`)

Use Redis as storage.

## Install

```bash
npm install @playwright-orchestrator/core @playwright-orchestrator/redis --save-dev
```

## Usage

```bash
export CONNECTION_STRING="redis://localhost:6379"
npx playwright-orchestrator init redis
npx playwright-orchestrator create redis --workers 2
npx playwright-orchestrator run redis --run-id <run-id>
```

## Options

| Option                | Env variable        | Description         | Type     | Default | Required? |
| --------------------- | ------------------- | ------------------- | -------- | ------- | --------- |
| `--connection-string` | `CONNECTION_STRING` | Connection string   | `string` | -       | yes       |
| `--name-prefix`       | `TABLE_NAME_PREFIX` | Records name prefix | `string` | `pw`    | no        |
| `--ttl`               | `TTL`               | TTL in days         | `number` | `30`    | no        |

## Notes

- Every key expires after `--ttl` days. A test's history is refreshed each time it runs, so only a test that has not run within the TTL loses its history.
- Use a Redis instance that persists data (RDB or AOF) if a restart during a run should not lose the queue.
