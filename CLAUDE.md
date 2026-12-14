# CLAUDE.md

Playwright Orchestrator is a CLI that splits Playwright tests across shards and workers, ordering them by an Exponential Moving Average (EMA) of past durations and failures. `packages/core` holds the CLI, runner and adapter interfaces; `file`, `pg`, `mysql`, `mongo`, `dynamo-db` and `redis` are storage adapters.

## Commands

```bash
pnpm install          # Install dependencies
pnpm build            # Clean build (no source maps)
pnpm watch            # Watch mode compilation
pnpm typecheck        # tsc -b over packages/* (also emits dist), then tests, e2e and root configs
pnpm lint             # ESLint with type-aware rules
pnpm format:check     # Prettier check (pnpm format to fix)

pnpm test:unit        # tests/unit: no processes spawned
pnpm test:integration # tests/integration: spawn the built CLI and Playwright
pnpm test:e2e         # tests/e2e: every storage adapter (max 2 threads)
pnpm test-update      # Update vitest snapshots in tests/__snapshots__

# Run a single test file (prefer this over running the full suite)
npx vitest run tests/unit/result-recording.test.ts

# E2E tests auto-setup their own database — no manual DB startup needed
# For core changes, running one storage adapter's e2e test is sufficient.
# The e2e project's globalSetup serves the web server on port 4321 before any test starts
npx vitest run tests/e2e/pg.test.ts --maxWorkers=1
```

### Before calling a change done

1. `pnpm typecheck`, which also rebuilds `packages/core/dist`. Integration and e2e tests spawn the built CLI, so a stale `dist` gives misleading results.
2. `pnpm lint` and `pnpm format:check`
3. The unit and integration tests that cover the change, or `pnpm test:unit` and `pnpm test:integration`
4. One adapter's e2e test for changes to core or adapter behavior. CI runs each adapter separately with `--maxWorkers=1`.

### E2E environment

- Databases run in containers through testcontainers, so Docker or Podman must be running. `vitest.config.ts` finds the Podman socket itself.
- Run e2e with `--maxWorkers=1`. Two workers can run out of memory (exit 137).
- Shard start and finish times are checked against the host clock, so a drifting Podman VM clock fails those checks.

## Rules that are easy to break

### Adapters must behave the same

- A change to `ShardHandler`, `ReportReader` or `TestRunStore` behavior must be made in all six adapters. The e2e snapshots in `tests/__snapshots__` are shared, so every adapter has to produce the same reports.
- `TestItem.meta` is stored as JSON in every backend. SQL queries filter on `meta->projects`. Changing its shape is fine: runs can only be resumed by the CLI version that created them.
- A SQL schema change needs a migration in the `pg`/`mysql` initializer and an "Upgrading to vX" entry in `docs/guide/migration.md` telling users to re-run `init`.
- File adapter access goes through `FileStore`, which takes locks in the order queue, config, results. Don't call `withLock` directly or nest two `FileStore` calls.

### Playwright behavior the runner depends on

- `test.ok()` is `true` for interrupted tests and for serial-group tests skipped after a failure. Status is decided from every child's last result when the Playwright process exits (`BatchOutcome`), and interrupted results are reported as not ok.
- `--test-list` (Playwright ≥ 1.56) matches the project, file and title path exactly. It splits each line on `›` if the line contains one, so batches with `›` in a title fall back to `--grep`. When nothing matches, Playwright exits successfully, so tests that never report a result are saved as failed.
- Playwright stops gracefully on SIGINT and dies on SIGTERM. The runner forwards SIGINT to its Playwright processes.

### Code conventions

- ESM throughout: relative imports use `.js` extensions. `playwright-tools/annotations.cts` is CommonJS on purpose (it is imported by user test files as `@playwright-orchestrator/core/annotations`); keep it `.cts`.
- A dependency used by more than one `package.json` takes its range from the `catalog:` in `pnpm-workspace.yaml`. Peer dependency ranges stay in `package.json`, because they're kept wider than the version tests run against.
- Commits follow Conventional Commits with an optional adapter scope, e.g. `fix(redis): …`.
- `CODING_STANDARDS.md` holds the judgement calls on naming, comments and reuse that every review checks.

## Architecture and decisions

Design docs live in `docs/` (index: `docs/README.md`). Read the page for the area you change:

- `docs/architecture/overview.md`: packages, `create`/`run` flow, DI containers, plugin loading
- `docs/architecture/scheduling.md`: EMA, new-test estimates, batch modes
- `docs/architecture/test-selection.md`: test IDs, `--test-list` and `--grep`
- `docs/architecture/shard-lifecycle.md`: heartbeat, claims, repeat runs, signals
- `docs/architecture/test-status.md`: how pass/fail is decided
- `docs/architecture/adapters.md`: adapter contract, per-backend storage, adding an adapter

`docs/decisions/` holds ADRs. A change to a documented decision updates or supersedes its ADR in the same PR.

## Agent skills

### Issue tracker

GitHub Issues on `rostmanrk/playwright-orchestrator`, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage roles, with label names unchanged. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one root `GLOSSARY.md`, ADRs in `docs/decisions/`. See `docs/agents/domain.md`.
