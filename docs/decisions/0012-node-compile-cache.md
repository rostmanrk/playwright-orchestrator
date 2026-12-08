---
description: "The CLI enables the Node compile cache for itself and for the Playwright processes it starts."
---

# 0012. Node compile cache

Status: Accepted

Date: 2026-12-06

## Context

Every batch starts a new Playwright process ([batch-process.ts](../../packages/core/src/runner/batch-process.ts)), and with `--batch-mode off` that means one process for each test. Process startup is therefore a cost paid many times in a run, and the orchestrator CLI itself starts once for each shard.

Node can cache the compiled code of loaded modules on disk (`module.enableCompileCache()`). Commit fc11055 enabled it for the CLI and for the Playwright processes, stating that it cuts their startup by about 20%. The user guide section [Faster startup with Node's compile cache](../guide/batching-and-grouping.md#faster-startup-with-node-s-compile-cache) gives the user-facing view.

Two details of the Node API shape the implementation:

- A child process does not inherit an enabled cache. It only uses the cache when `NODE_COMPILE_CACHE` is set in its environment.
- When `NODE_COMPILE_CACHE` is set, `enableCompileCache()` returns the versioned subdirectory inside it, and not the directory the user gave. If the code wrote that subdirectory back to the variable, a child would create another versioned subdirectory inside it and cache there, instead of sharing the CLI's cache. Commit 577e3ed fixed this.

## Decision

[cli.ts](../../packages/core/src/cli.ts) is the executable entry point. It calls `module.enableCompileCache()` before it imports anything else, so that the CLI's own modules are cached as well. It then sets `process.env.NODE_COMPILE_CACHE ??= directory`. The runner builds each Playwright environment from `process.env`, so the spawned processes see the variable.

`??=` keeps a value the user has set. By default, with no user value, the cache directory is the one Node picked (under the system temp directory), and the children inherit it.

The package requires Node 22.8: `module.enableCompileCache()` was added in 22.8, and the first version of this change declared 22.1, so the CLI failed at startup on 22.1 to 22.7 (commit 2829c00). The requirement is in the `engines` field of [package.json](../../packages/core/package.json) and in the [user guide](../guide/getting-started.md#installation).

Users can turn the cache off with `NODE_DISABLE_COMPILE_CACHE=1`, which is a Node feature. On CI they can keep the directory between jobs by setting `NODE_COMPILE_CACHE` and caching that path; the [user guide](../guide/batching-and-grouping.md#faster-startup-with-node-s-compile-cache) has an example. Node checks each cache entry against its source file, so a stale cache is not used.

## Consequences

- Both the CLI and every Playwright child start faster. The effect is larger the more batches a run has.
- The change raised the minimum Node version, and commit fc11055 is marked as a breaking change for this reason.
- The cache is stored on disk, by default in the system temp directory, so on CI each job builds it again unless the directory is cached between jobs (the user guide says so).
- `cli.ts` must call `enableCompileCache` before any other import. Static imports are hoisted, which is why the rest of the CLI is loaded with dynamic `await import`. Do not convert them to static imports.
- Code that spawns another Node process has to pass `process.env` through, or the child will not use the cache.
