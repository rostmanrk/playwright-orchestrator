---
description: 'The Amazon DynamoDB storage adapter: one table, AWS SDK credentials, items expire after a TTL. Options and CI example.'
---

# DynamoDB (`dynamo-db`)

Use Amazon's DynamoDB as storage. There is no server to run, and run data expires on its own after the TTL.

## Install

```bash
npm install @playwright-orchestrator/core @playwright-orchestrator/dynamo-db --save-dev
```

## Usage

```bash
npx playwright-orchestrator init dynamo-db
npx playwright-orchestrator create dynamo-db --workers 2
npx playwright-orchestrator run dynamo-db --run-id <run-id>
```

## Options

| Option                | Env variable        | Description                                   | Type     | Default                   | Required? |
| --------------------- | ------------------- | --------------------------------------------- | -------- | ------------------------- | --------- |
| `--table-name-prefix` | `TABLE_NAME_PREFIX` | Table name prefix                             | `string` | `playwright-orchestrator` | no        |
| `--ttl`               | `TTL`               | TTL in days                                   | `number` | `30`                      | no        |
| `--endpoint-url`      | -                   | DynamoDB endpoint URL, e.g. for DynamoDB Local | `string` | -                         | no        |

## Notes

- Credentials and region come from the AWS SDK's default chain: environment variables, the shared AWS profile, or a role (for example GitHub OIDC with `aws-actions/configure-aws-credentials`).
- `init` creates one table, `{prefix}-tests`, and turns on its TTL. It needs permission to create and update tables. `create`, `run` and `create-report` need read and write access to that table.
- Every item gets a TTL of `--ttl` days.

## CI example

[dynamo-db.yml](https://github.com/rostmanrk/playwright-orchestrator/blob/main/.github/workflows/dynamo-db.yml) runs three shards on GitHub Actions with OIDC credentials.
