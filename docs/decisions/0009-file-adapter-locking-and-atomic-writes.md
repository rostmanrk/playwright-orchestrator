---
description: 'The file adapter goes through FileStore, which locks the queue, config and results files in that order and writes every file atomically.'
---

# 0009. File adapter locking and atomic writes

Status: Accepted

Date: 2026-10-29

## Context

The file adapter keeps a run in JSON files in one directory: the queue, the config, the claimed tests, the results and the shared history ([file-paths.ts](../../packages/file/src/file-paths.ts)). Several shards, which are separate processes, read and write these files at the same time, and any of them can be killed at any moment. The other adapters get atomicity from their database. This one has to build it.

Problems found, each with its commit:

- `writeFile` truncates the file and then writes in chunks, so another process could read half of `tests.history.json` and fail with a JSON parse error. A crash could leave the file truncated (5591332).
- The lock library's default retry backoff starts at 1 s and doubles. The locks are held for a few milliseconds, but contending shards waited seconds for each other (f1a9342).
- `startShard` rewrote the queue and claimed files while holding only the config lock, but `popNextTest` and `saveTestResult` change them under the queue lock. A repeat run started while the first run's shards were still working could lose their updates (ea02030).
- The repeat-run rebuild rewrote the results file with no lock, so a result saved at the same moment could be lost (3d065af).
- A repeat run replaced the queue with the failed tests only and dropped the tests the previous run never claimed, for example after an interrupt (f1a9342).

## Decision

[file-utils.ts](../../packages/file/src/file-utils.ts) provides two primitives. Every access goes through [FileStore](../../packages/file/src/file-store.ts), which uses them: `withRunFiles` takes the locks of the run files it is given in the order below, whatever order they are listed in, and gives the claimed file only with the queue lock; `withHistory` takes the history lock alone; `createRun` writes a new run's files. Each write is atomic and happens when it is called, so the caller decides the write order.

`withLock` uses `proper-lockfile`, which marks a lock stale after 10 s (its default). Retries are 200 attempts, 50 to 100 ms apart. The code comment says the retries span at least 20 s, longer than the stale time, so a waiting shard outlasts a lock left by a crashed process and takes it over. (By arithmetic, 200 attempts at 50 to 100 ms is 10 to 20 s, so the comment's figure is the upper end.) A live holder releases within milliseconds, so waits are short.

`writeFileAtomic` writes a temporary file in the same directory (`<file>.<pid>.<uuid>.tmp`), calls `fsync` on it, renames it over the target, then calls `fsync` on the directory so the rename itself survives a crash. The directory sync is skipped on Windows, which cannot open a directory. Readers see the old or the new file, never a part.

Lock order. Locks are taken in the order queue file, config file, results file. The queue lock is never taken while holding the config or results lock. `startShard` holds the queue, config and results locks, and `claimNextTest` holds the queue and config locks. `recordTestResult` takes the history, results and queue locks one at a time, never nested, and removes the claim under the queue lock after it saves the result.

Claims ([0006](0006-claims-and-heartbeat-dead-shard-detection.md)):

- `claimNextTest` writes the claim to the claimed file before it writes the queue, and `recordTestResult` removes the claim after it saves the result. A crash can therefore leave a test in two places (queued and claimed, or with a result and claimed), but never in none.
- The repeat-run rebuild skips an abandoned claim when the test is already queued or has a result.
- A run created before claims were recorded has no claimed file, and reading it gives no claims instead of an `ENOENT` error.

The repeat run rebuild ([file-shard-handler.ts](../../packages/file/src/file-shard-handler.ts)) runs holding the queue, config and results locks. It queues the unclaimed, the failed and the abandoned tests, removes the failed results, and sorts the queue in descending order of `order`, because tests are popped from the end of the array.

## Consequences

- Shards coordinate only through the files in one directory, so they must share it.
- Every state change reads and rewrites the whole JSON file, so the cost of a claim grows with the size of the queue.
- A new access must go through `FileStore`, which writes atomically and takes locks in the order above. Nesting two `FileStore` calls bypasses that order and can deadlock shards.
- A claim that has a result is harmless, so crash recovery needs no cleanup pass.
- Tests: [file-store.test.ts](../../tests/unit/file-store.test.ts), [file-shard-handler.test.ts](../../tests/unit/file-shard-handler.test.ts). See [adapters.md](../architecture/adapters.md).
