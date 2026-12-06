---
description: 'The file storage adapter: keeps run data in JSON files in a local directory. For local runs and tests.'
---

# File (`file`)

Use as a storage locally created file. Created purely for testing, but still may work for someone: every shard must see the same directory, so it fits runs on one machine or on machines that share a filesystem.

## Install

```bash
npm install @playwright-orchestrator/core @playwright-orchestrator/file --save-dev
```

## Usage

```bash
npx playwright-orchestrator init file
npx playwright-orchestrator create file --workers 2
npx playwright-orchestrator run file --run-id <run-id>
```

## Options

| Option        | Env variable | Description                      | Type     | Default     | Required? |
| ------------- | ------------ | -------------------------------- | -------- | ----------- | --------- |
| `--directory` | `DIRECTORY`  | Directory to store test run data | `string` | `test-runs` | no        |

## Notes

- Each run is a set of JSON files in the directory, and `tests.history.json` keeps the history of every test across runs. Keep the directory between runs to keep the history.
- Shards coordinate through file locks, so several shards on one machine are safe.
