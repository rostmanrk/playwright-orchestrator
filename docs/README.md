---
description: 'How Playwright Orchestrator works inside and why: index of the architecture pages and decision records, for contributors.'
---

# Developer documentation

This directory explains how Playwright Orchestrator works inside and why it is built that way. It is written for contributors. User-facing behavior, CLI options and installation are in the [user guide](guide/getting-started.md) and are not repeated here. Agent and tooling rules are in [CLAUDE.md](../CLAUDE.md).

## Architecture

- [Overview](architecture/overview.md): packages, the `create` and `run` flows, dependency injection, plugins, source tree.
- [Scheduling](architecture/scheduling.md): EMA, failure weighting, estimates for new tests, batch modes, grouping.
- [Test selection](architecture/test-selection.md): test IDs, `--test-list`, the `--grep` fallback.
- [Shard lifecycle](architecture/shard-lifecycle.md): heartbeats, claims, dead shard detection, repeat runs, signals.
- [Test status](architecture/test-status.md): how a test's pass or fail status and duration are decided.
- [Adapters](architecture/adapters.md): the adapter interfaces and how each storage backend implements them.

## Decisions

Each file in `decisions/` records one design choice and the reason for it. The architecture pages link to them where a choice has a reason worth keeping.

1. [0001. EMA, longest first, with failure weight](decisions/0001-ema-longest-first-with-failure-weight.md)
2. [0002. Estimate new tests from medians](decisions/0002-estimate-new-tests-from-medians.md)
3. [0003. Status from every child's last result](decisions/0003-status-from-every-childs-last-result.md)
4. [0004. Missing results are saved as failed](decisions/0004-missing-results-saved-as-failed.md)
5. [0005. `--test-list` exact selection with a `--grep` fallback](decisions/0005-test-list-exact-selection-grep-fallback.md)
6. [0006. Claims and heartbeat for dead shard detection](decisions/0006-claims-and-heartbeat-dead-shard-detection.md)
7. [0007. Claim a batch only when a worker is free](decisions/0007-claim-batch-only-when-worker-free.md)
8. [0008. Graceful SIGINT, exit on the second signal](decisions/0008-graceful-sigint-two-signal-exit.md)
9. [0009. File adapter locking and atomic writes](decisions/0009-file-adapter-locking-and-atomic-writes.md)
10. [0010. Redis Lua scripts: raw strings and explicit keys](decisions/0010-redis-lua-raw-strings-and-keys.md)
11. [0011. Error listeners on database clients](decisions/0011-error-listeners-on-db-clients.md)
12. [0012. Node compile cache](decisions/0012-node-compile-cache.md)
13. [0013. Runs are resumable only by the same version](decisions/0013-runs-resumable-only-by-same-version.md)
14. [0014. Per-command DI container and runtime plugins](decisions/0014-per-command-di-container-runtime-plugins.md)
15. [0015. Private, complete error logs](decisions/0015-private-complete-error-logs.md)
16. [0016. Auto batch mode](decisions/0016-auto-batch-mode.md)
17. [0017. The run config is stored as JSON and holds the counters](decisions/0017-run-config-stored-as-json.md)
18. [0018. Telemetry goes to an optional sink, not through the storage contract](decisions/0018-telemetry-sink.md)

## Adding an ADR

Create `decisions/NNNN-slug.md`, numbered after the last one, with this shape:

```markdown
# NNNN. Title

Status: Accepted

## Context

## Decision

## Consequences
```

Rules:

- When a code change alters a documented decision, update the ADR or supersede it with a new one in the same pull request.
- Code comments explain only what the code alone cannot say. The rationale for a design lives in an ADR, and the architecture pages link to it.
- Architecture pages describe what the code does now. If you change behavior, change the page in the same pull request.
