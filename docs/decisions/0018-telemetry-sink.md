---
description: 'Core hands run telemetry to an optional telemetry sink, apart from the storage contract. It never blocks or fails a shard.'
---

# 0018. Telemetry goes to an optional sink, not through the storage contract

Status: Accepted (not implemented yet)

Date: 2026-12-24

## Context

The planned hosted adapter keeps a run's scheduling data in a hosted service, like any other adapter. It also records how the run executed: environment parts, batches and every test attempt with timings. Only core sees these. They are not scheduling data, no shard needs them to share a run, and the other adapters have no use for them.

A change to `ShardHandler`, `ReportReader` or `TestRunStore` has to be made in every adapter ([adapters.md](../architecture/adapters.md)). Telemetry must also never slow down or fail a test run.

## Decision

`run` gets a new optional interface, the telemetry sink:

- `record(event)` returns at once and never throws.
- `flush(timeout)` sends what is buffered and resolves when the buffer is empty or the time is up. It never rejects.

Core binds a sink that does nothing. An adapter can bind its own in `register`, and only the hosted adapter does. Buffering, redaction, retries and upload belong to that adapter.

Core records four events:

| Event | When | Contents |
| --- | --- | --- |
| `environment-part-ready` | A part is ready or failed to start | kind, start, ready, error |
| `environment-part-stopped` | A part has stopped | kind, stop, error |
| `batch` | A batch ended and its results were saved | claim and Playwright times, outcome, all its test attempts, including one for each test that did not report |
| `shard-ended` | The shard environment has stopped | completed, interrupted or error |

A batch and its attempts are one event because core also saves results only when the batch ends, so a shard that dies loses the same tests from both.

At the end of a shard, core records `shard-ended`, flushes, and then calls `finishShard`. A finished shard has therefore sent everything it could.

- The heartbeat runs until the flush ends. Otherwise a slow flush could make a live shard look dead ([0006](0006-claims-and-heartbeat-dead-shard-detection.md)).
- The flush waits at most 30 seconds, or 3 seconds after an interrupt, and `finishShard` is called either way. A run that never finishes cannot start a repeat run.
- On the first signal core also flushes at once. GitHub Actions sends SIGTERM 7.5 seconds after SIGINT, and a second signal exits immediately ([0008](0008-graceful-sigint-two-signal-exit.md)).

The run's metadata and facts about the shard's host are not events. They are known before the first batch, so the adapter sends them with `saveRun` and `startShard`.

## Considered options

- **Telemetry arguments on the storage contract.** Rejected: every adapter would accept data that only one of them uses.
- **Upload each batch's blob report and parse it in the service.** Rejected: it ties the service to Playwright's internal format, and the blob knows nothing of claims or shards.
- **A separate Playwright reporter added by the user.** Rejected: it does not see shards, batches or claims.
- **One event per test attempt, sent on a timer.** Rejected: it shows attempts sooner, but makes about three times as many requests on a large run.
- **Flush in a `@preDestroy` hook.** Rejected: when a command throws, `handle()` calls `program.error`, which exits the process before the container is unbound. The telemetry of failed shards would be lost.

## Consequences

- The other adapters, the contract suite and the shared snapshots do not change.
- Attempts appear only when their batch ends, which can take minutes for the first batches of a large run.
- A SIGKILL or a second signal loses the running batches and the finished ones not sent yet.
- Core has to give each batch its claim times and worker slot, and `test-result-reporter` has to report the start time, the expected status, the file and all errors.
- CPU and memory samples can be added later as another event type.
