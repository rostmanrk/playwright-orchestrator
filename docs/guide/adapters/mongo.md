---
description: 'The MongoDB storage adapter: connection string, database, collection prefix and TLS options, the per-run test limit, CI example.'
---

# MongoDB (`mongo`)

Use MongoDB as storage.

## Install

```bash
npm install @playwright-orchestrator/core @playwright-orchestrator/mongo --save-dev
```

## Usage

```bash
export CONNECTION_STRING="mongodb://username:password@localhost:27017/"
export DB=tests
npx playwright-orchestrator init mongo
npx playwright-orchestrator create mongo --workers 2
npx playwright-orchestrator run mongo --run-id <run-id>
```

## Options

| Option                             | Env variable                     | Description                                                 | Type     | Default                   | Required? |
| ---------------------------------- | -------------------------------- | ----------------------------------------------------------- | -------- | ------------------------- | --------- |
| `--connection-string`              | `CONNECTION_STRING`              | Connection string                                           | `string` | -                         | yes       |
| `--db`                             | `DB`                             | Database name. Without it, the database in the connection string is used | `string` | -                         | no        |
| `--collection-name-prefix`         | `TABLE_NAME_PREFIX`              | Collection(s) name prefix                                   | `string` | `playwright_orchestrator` | no        |
| `--tls`                            | `TLS`                            | Enable TLS                                                  | -        | -                         | no        |
| `--tls-ca`                         | `TLS_CA`                         | Path to the TLS CA file                                     | `string` | -                         | no        |
| `--tls-key`                        | `TLS_KEY`                        | Path to the file with the client certificate and key        | `string` | -                         | no        |
| `--tls-key-password`               | `TLS_KEY_PASSWORD`               | Password of the key file                                    | `string` | -                         | no        |
| `--tls-passphrase`                 | `TLS_PASSPHRASE`                 | TLS passphrase                                              | `string` | -                         | no        |
| `--tls-allow-invalid-certificates` | `TLS_ALLOW_INVALID_CERTIFICATES` | Allow invalid certificates                                  | -        | -                         | no        |
| `--tls-allow-invalid-hostnames`    | `TLS_ALLOW_INVALID_HOSTNAMES`    | Allow invalid hostnames                                     | -        | -                         | no        |
| `--tls-insecure`                   | `TLS_INSECURE`                   | Allow insecure                                              | -        | -                         | no        |
| `--debug`                          | `DEBUG`                          | Add extra fields for some collections                       | -        | -                         | no        |

## Notes

- `init` creates the collections and an index. It needs permission to create them.
- One run holds at most 65,535 queue entries. An entry is a test or a serial group, once per project.

## CI example

[mongo.yml](https://github.com/rostmanrk/playwright-orchestrator/blob/main/.github/workflows/mongo.yml) runs three shards on GitHub Actions with a TLS client certificate from a secret.
