# Glossary

**Run**: one test run, made by `create` and named by its run ID. Every shard that runs it and every [repeat run](#repeat-run) of it belong to the same run.

**Project**: a Playwright project from the user's Playwright config, such as `chromium`.

**Repeat run**: a later pass over a finished [run](#run) that queues its failed tests and the tests of dead shards again. It is an attempt within the same run, not a new run.

**Scheduling data**: what a storage adapter keeps so shards can share a run: the queue, the claims, the results, the shards and the test histories. Avoid: run data.

**Test history**: a test's EMA and its last results (up to the history window), shared by every run. Scheduling orders tests by it, and the report counts fails from it.

**Serial group**: a `describe` (or file) in serial mode, stored and scheduled as one entry. Its tests are the group's children; each reports the group's test ID and is told apart by its title path.

**Batch**: the tests a shard claims together and runs in one [batch process](#batch-process); the batch mode decides how many. Core claims them in [batch-claimer.ts](packages/core/src/batch/batch-claimer.ts).

**Batch process**: the one Playwright process that runs a batch: core picks `--test-list` or `--grep`, runs Playwright, decides the [batch outcome](#batch-outcome) from its events and records each result. Core runs it in [batch-process.ts](packages/core/src/runner/batch-process.ts).

**Batch outcome**: the final status and duration of each entry in a batch, decided from every child's last result when Playwright exits; an entry that did not report all its runs fails. Core decides it in [batch-outcome.ts](packages/core/src/runner/batch-outcome.ts).

**Batch progress**: what the terminal shows of a running batch: its entries and their children, built from Playwright's events while it runs and marked from the [batch outcome](#batch-outcome) when it ends. It is for display only. Core shows it in [test-execution-reporter.ts](packages/core/src/runner/test-execution-reporter.ts).

**Result recording**: applying one test result to the test history, which gives the new EMA, the trimmed history and the test's report row. Core does it in [result-recording.ts](packages/core/src/adapters/result-recording.ts); an adapter only loads and stores the test history atomically.

**Shard environment**: what a shard's batches run against: the loaded Playwright config, browser servers, web servers, the temporary config, global setup and setup projects. It is started before the first batch and torn down after the last, and gives the batches a Playwright that runs with the temporary config. Each part starts with a stop that is safe in any state, and the environment stops them in reverse. Core runs it in [shard-environment.ts](packages/core/src/runner/shard-environment.ts).

**Telemetry sink**: where core sends what it records about how a shard executes: its [shard environment](#shard-environment), its [batches](#batch) and every attempt of their tests. It does nothing unless the adapter provides one, and it never holds [scheduling data](#scheduling-data). See [ADR 0018](docs/decisions/0018-telemetry-sink.md). Avoid: metrics, analytics.
