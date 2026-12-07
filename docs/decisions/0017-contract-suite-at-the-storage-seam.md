---
description: 'Every storage adapter runs one contract suite that calls Initializer, TestRunCreator, ShardHandler and Adapter directly.'
---

# 0017. Contract suite at the storage seam

Status: Accepted

Date: 2026-12-06

## Context

Six adapters implement the same interfaces ([adapters.md](../architecture/adapters.md)), and they must behave the same. Until now the only test that ran every adapter was the e2e storage suite, which drives the built CLI and real Playwright processes and compares the final reports with shared snapshots. That suite:

- reaches the adapters only through `create`, `run` and `create-report`, so it exercises the claim, repeat-run and report paths that three scenarios happen to take;
- blanks `duration`, `averageDuration`, `lastSuccessfulRunTimestamp` and `fails` before comparing, so the history and EMA each adapter stores are not checked;
- builds the report after every test has a result, so it cannot see which rows `getReportData` returns for tests without one.

Only the file adapter had unit tests for its shard handler. The first run of the contract suite found adapters that differ in behavior no test covered:

- pg and mysql do not mark a run finished when a shard ID finishes a second time, so a CI retry with the same ID blocks the next repeat run.
- redis queues the failed tests of a repeat run in the order their results were saved.
- redis and dynamo-db reset the counters of a repeat run to the failed tests only, leaving out tests that were never claimed.
- dynamo-db `getNextTestByProject` filters on an attribute that is never written, so it never returns a test. Batches with `--grouping project` then hold one test each.
- mysql trims history by a timestamp with one-second precision, so results saved in the same second may drop the newest one.
- pg, mysql and dynamo-db report tests that have no result, and mysql and dynamo-db give a test that never passed a `lastSuccessfulRunTimestamp` of `null` or `0`.

Each adapter's e2e test file lists the cases it fails as `knownFailures`.

## Decision

A contract suite, [storage-contract/](../../tests/utils/storage-contract/), states the behavior of the storage seam as cases and runs them against every adapter:

- It covers the whole seam: `Initializer`, then `TestRunCreator`, then `ShardHandler` and `Adapter`. Assertions go only through interface methods (`getNextTest`, `getNextTestByProject`, `getRemainingCounters`, `startShard`, `getReportData`), never by reading tables, keys or files.
- It builds each adapter the way the CLI does: the package's `createOptions` parses the same arguments the e2e suite passes, and its `register` binds the adapter into a container. Each simulated shard gets its own container and `RunContext`. A stub `RunInfoLoader` replaces `playwright --list`.
- It runs inside `defineStorageSuite`, on the database each e2e test file already starts, and for the file adapter also in the unit project, without Docker.
- Cases share the database. Each case creates its own run and uses test IDs of its own, because test history is shared across runs.
- A dead shard is a shard started with a heartbeat timeout of 1 ms. Some adapters compare `aliveUntil` with the database clock, so fake timers cannot move time.
- An adapter that fails a case lists the case ID in `knownFailures`, which runs it as `it.fails`. The fix that makes the case pass also fails `it.fails`, so it has to remove the entry.

The three e2e CLI scenarios stay, as smoke tests of the whole `create`, `run` and `create-report` flow.

## Consequences

- A behavior every adapter must share is added as a case in the contract suite. A difference between adapters fails a named case for the adapter that differs, with no Playwright process involved.
- The behavior the cases fix, beyond what the architecture pages already described: `finishShard` marks the run finished every time a shard finishes, even with a shard ID that finished before; a repeat run hands out its tests longest EMA first; `getReportData` returns only tests with a saved result; `lastSuccessfulRunTimestamp` is undefined for a test that never passed.
- The file adapter's unit tests keep only what is specific to it: locks, crash ordering between its files, and runs without a claimed file.
- Each run of an adapter's e2e test file runs the contract cases too, which adds seconds, not minutes, per adapter.
