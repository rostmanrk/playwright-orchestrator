---
description: 'The PostgreSQL storage adapter: connection string, table prefix and SSL options, init and upgrades, CI example.'
---

# PostgreSQL (`pg`)

Use PostgreSQL as storage.

## Install

```bash
npm install @playwright-orchestrator/core @playwright-orchestrator/pg --save-dev
```

## Usage

```bash
export CONNECTION_STRING="postgres://username:password@localhost:5432/postgres"
npx playwright-orchestrator init pg
npx playwright-orchestrator create pg --workers 2
npx playwright-orchestrator run pg --run-id <run-id>
```

## Options

| Option                | Env variable        | Description                   | Type     | Default                   | Required? |
| --------------------- | ------------------- | ----------------------------- | -------- | ------------------------- | --------- |
| `--connection-string` | `CONNECTION_STRING` | Connection string             | `string` | -                         | yes       |
| `--table-name-prefix` | `TABLE_NAME_PREFIX` | Table(s) name prefix          | `string` | `playwright_orchestrator` | no        |
| `--ssl-ca`            | `SSL_CA`            | Path to the SSL CA file       | `string` | -                         | no        |
| `--ssl-cert`          | `SSL_CERT`          | Path to the certificate file  | `string` | -                         | no        |
| `--ssl-key`           | `SSL_KEY`           | Path to the SSL key file      | `string` | -                         | no        |

## Notes

- `init` creates the tables and needs permission to create them. Run it once, and again after an upgrade that the [Migration guide](../migration.md) lists: it also applies schema migrations.
- `create`, `run` and `create-report` only need read and write access to the tables.

## CI example

[pg.yml](https://github.com/rostmanrk/playwright-orchestrator/blob/main/.github/workflows/pg.yml) runs three shards on GitHub Actions with the connection string from a secret.
