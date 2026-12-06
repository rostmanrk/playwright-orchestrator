---
description: 'The MySQL storage adapter: connection string, table prefix and SSL options, init and upgrades.'
---

# MySQL (`mysql`)

Use MySQL as storage.

## Install

```bash
npm install @playwright-orchestrator/core @playwright-orchestrator/mysql --save-dev
```

## Usage

```bash
export CONNECTION_STRING="mysql://username:password@localhost:3306/database"
npx playwright-orchestrator init mysql
npx playwright-orchestrator create mysql --workers 2
npx playwright-orchestrator run mysql --run-id <run-id>
```

## Options

| Option                            | Env variable                    | Description                                  | Type     | Default                   | Required? |
| --------------------------------- | ------------------------------- | -------------------------------------------- | -------- | ------------------------- | --------- |
| `--connection-string`             | `CONNECTION_STRING`             | Connection string                            | `string` | -                         | yes       |
| `--table-name-prefix`             | `TABLE_NAME_PREFIX`             | Table(s) name prefix                         | `string` | `playwright_orchestrator` | no        |
| `--ssl-profile`                   | `SSL_PROFILE`                   | The SSL profile overrides other SSL options. | `string` | -                         | no        |
| `--ssl-ca`                        | `SSL_CA`                        | Path to the SSL CA file                      | `string` | -                         | no        |
| `--ssl-cert`                      | `SSL_CERT`                      | Path to the certificate file                 | `string` | -                         | no        |
| `--ssl-key`                       | `SSL_KEY`                       | Path to the SSL key file                     | `string` | -                         | no        |
| `--ssl-passphrase`                | `SSL_PASSPHRASE`                | SSL passphrase                               | `string` | -                         | no        |
| `--ssl-reject-unauthorized`       | `SSL_REJECT_UNAUTHORIZED`       | SSL reject unauthorized                      | -        | -                         | no        |
| `--ssl-verify-server-certificate` | `SSL_VERIFY_SERVER_CERTIFICATE` | SSL verify server certificate                | -        | -                         | no        |

## Notes

- `init` creates the tables and needs permission to create them. Run it once, and again after an upgrade that the [Migration guide](../migration.md) lists: it also applies schema migrations.
- `create`, `run` and `create-report` only need read and write access to the tables.
