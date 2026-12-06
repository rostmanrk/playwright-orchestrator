---
description: 'Batch modes (auto, off, time, count) that run several tests per Playwright process, grouping by test or project, and the Node compile cache.'
---

# Batching and grouping

## Batching

Batching groups multiple tests into a single Playwright process invocation. This reduces per-test overhead and is most effective when individual tests are short and launch time dominates runtime.

**`--batch-mode auto` (default):** Dynamically sizes batches based on remaining work. Uses EMA-estimated total remaining time and test count to compute a duration budget (`T_remaining / √N_remaining`) and a count cap (`⌈√N_remaining⌉`) — whichever is hit first ends the batch. No configuration required.

**`--batch-mode off`:** Each test runs in its own process. Safe for all workloads.

**`--batch-mode time`:** Groups tests until their predicted total duration approximately reaches `--batch-target` seconds. Produces batches of roughly equal wall-clock length — best for even distribution across shards.

**`--batch-mode count`:** Groups exactly `--batch-target` tests per batch. Predictable batch sizes regardless of individual test duration.

## Grouping

**`--grouping test` (default):** Each test is a separate scheduling unit \* each project. Most granular control; recommended for most setups.

**`--grouping project`:** Tests are grouped by Playwright project before scheduling. Uses a less optimized query. Only consider this if your workload has a specific reason to prefer project-level grouping — the default (`test`) is recommended.

## Faster startup with Node's compile cache

The orchestrator enables [Node's compile cache](https://nodejs.org/api/module.html#module-compile-cache) for itself and for every Playwright process it starts, which makes each batch start about 20% faster. By default the cache is kept in the system temp directory, so on CI each job builds it again. To reuse it between jobs, point `NODE_COMPILE_CACHE` at a directory and cache it:

```yaml
- uses: actions/cache@v4
  with:
      path: .cache/node-compile-cache
      key: node-compile-cache-${{ runner.os }}-${{ hashFiles('**/package-lock.json', '**/pnpm-lock.yaml', '**/yarn.lock') }}
      restore-keys: node-compile-cache-${{ runner.os }}-
- run: npx playwright-orchestrator run ...
  env:
      NODE_COMPILE_CACHE: .cache/node-compile-cache
```

The key uses your lockfile, since most of the cached code comes from `node_modules`. Node checks each cached entry against its source file, so a stale cache is never used. Set `NODE_DISABLE_COMPILE_CACHE=1` to turn it off.
