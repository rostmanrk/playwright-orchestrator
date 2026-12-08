# Changelog

## [1.9.0](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.8.0...v1.9.0) (2026-12-06)

- perf(core): compile cache, claim batches only for free workers, estimate new tests ([#74](https://github.com/rostmanrk/playwright-orchestrator/pull/74))
- test: reorganize and deduplicate the test suite ([#75](https://github.com/rostmanrk/playwright-orchestrator/pull/75))
- docs: add architecture docs and decision records ([#76](https://github.com/rostmanrk/playwright-orchestrator/pull/76))
- docs: add documentation site on GitHub Pages ([#77](https://github.com/rostmanrk/playwright-orchestrator/pull/77))
- fix(deps): override vulnerable transitive dependencies ([#78](https://github.com/rostmanrk/playwright-orchestrator/pull/78))

## [1.8.0](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.7.0...v1.8.0) (2026-11-25)

- chore(deps-dev): bump eslint from 10.13.0 to 10.14.0 in the npm-dependencies group ([#66](https://github.com/rostmanrk/playwright-orchestrator/pull/66))
- fix: keep shards running on connection and batch errors, re-run tests of killed shards ([#70](https://github.com/rostmanrk/playwright-orchestrator/pull/70))
- chore(deps): bump the npm-dependencies group across 1 directory with 14 updates ([#71](https://github.com/rostmanrk/playwright-orchestrator/pull/71))

## [1.7.0](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.6.0...v1.7.0) (2026-10-30)

- fix(file): prevent partial reads of storage files across shards ([#60](https://github.com/rostmanrk/playwright-orchestrator/pull/60))
- ci: run full test suite weekly and on manual dispatch ([#61](https://github.com/rostmanrk/playwright-orchestrator/pull/61))
- fix: security audit ([#62](https://github.com/rostmanrk/playwright-orchestrator/pull/62))
- chore(deps): bump the github-actions group across 3 directories with 7 updates ([#63](https://github.com/rostmanrk/playwright-orchestrator/pull/63))
- fix: harden test selection, result reporting and shard lifecycle ([#64](https://github.com/rostmanrk/playwright-orchestrator/pull/64))

## [1.6.0](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.5.1...v1.6.0) (2026-08-15)

- fix: add missing browsers parameter to setup and teardown methods ([#53](https://github.com/rostmanrk/playwright-orchestrator/pull/53))
- fix: improve browser setup logic to support browserName property ([#54](https://github.com/rostmanrk/playwright-orchestrator/pull/54))
- fix: handle Windows path issues ([#55](https://github.com/rostmanrk/playwright-orchestrator/pull/55))
- feat: support parameterized tests by matching on grep instead of file + location ([#57](https://github.com/rostmanrk/playwright-orchestrator/pull/57))

## [1.5.1](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.5.0...v1.5.1) (2026-07-11)

- Update deps.

## [1.5.0](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.4.3...v1.5.0) (2026-05-19)

- feat: add auto BatchMode ([#43](https://github.com/rostmanrk/playwright-orchestrator/pull/43))
- chore: upgrade testcontainers to v11 and vitest to v4 ([#44](https://github.com/rostmanrk/playwright-orchestrator/pull/44))

## [1.4.3](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.4.2...v1.4.3) (2026-05-12)

- feat: support Playwright 1.60+ internal API restructuring ([#42](https://github.com/rostmanrk/playwright-orchestrator/pull/42))

## [1.4.2](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.4.1...v1.4.2) (2026-04-22)

- fix: resolve playwright CLI directly and parse run info line-by-line ([#39](https://github.com/rostmanrk/playwright-orchestrator/pull/39))

## [1.4.1](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.4.0...v1.4.1) (2026-04-18)

- feat: add additional run configuration details to GHA report ([#37](https://github.com/rostmanrk/playwright-orchestrator/pull/37))
- feat: add global setup/teardown and project dependency support ([#38](https://github.com/rostmanrk/playwright-orchestrator/pull/38))

## [1.4.0](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.3.4...v1.4.0) (2026-04-06)

- feat: add per-shard tracking with start/finish timestamps ([#36](https://github.com/rostmanrk/playwright-orchestrator/pull/36))

## [1.3.4](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.3.3...v1.3.4) (2026-03-27)

- feat: replace AST parsing with _parallelMode for serial detection ([#34](https://github.com/rostmanrk/playwright-orchestrator/pull/34))

## [1.3.3](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.3.2...v1.3.3) (2026-03-25)

- feat: add WebServerManager and improve process exit handling ([#32](https://github.com/rostmanrk/playwright-orchestrator/pull/32))
- feat: add repeatEach support and streamline blob report output ([#33](https://github.com/rostmanrk/playwright-orchestrator/pull/33))

## [1.3.2](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.3.1...v1.3.2) (2026-03-22)

- feat: add --fail-on-test-failure option to run and create-report commands, improve clean ups. ([#30](https://github.com/rostmanrk/playwright-orchestrator/pull/30))
- fix: preserve full test result objects when requeueing failed tests ([#31](https://github.com/rostmanrk/playwright-orchestrator/pull/31))

## [1.3.1](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.3.0...v1.3.1) (2026-03-22)

- docs: restructure README ([#28](https://github.com/rostmanrk/playwright-orchestrator/pull/28))
- fix: resolve test reporting across all storage adapters ([#29](https://github.com/rostmanrk/playwright-orchestrator/pull/29))

## [1.3.0](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.2.1...v1.3.0) (2026-03-21)

- feat: add Redis adapter ([#18](https://github.com/rostmanrk/playwright-orchestrator/pull/18))
- Feature: add reuse browser support ([#20](https://github.com/rostmanrk/playwright-orchestrator/pull/20))
- feat: add batch mode infrastructure and refactor test runner ([#23](https://github.com/rostmanrk/playwright-orchestrator/pull/23))

## [1.2.1](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.2.0...v1.2.1) (2025-02-06)

No release notes.

## [1.2.0](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.1.4...v1.2.0) (2025-02-05)

No release notes.

## [1.1.4](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.1.3...v1.1.4) (2025-01-27)

No release notes.

## [1.1.3](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.1.2...v1.1.3) (2025-01-26)

No release notes.

## [1.1.2](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.1.1...v1.1.2) (2025-01-26)

No release notes.

## [1.1.1](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.1.0...v1.1.1) (2025-01-26)

No release notes.

## [1.1.0](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.0.5...v1.1.0) (2025-01-24)

No release notes.

## [1.0.5](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.0.4...v1.0.5) (2025-01-17)

No release notes.

## [1.0.4](https://github.com/rostmanrk/playwright-orchestrator/releases/tag/v1.0.4) (2025-01-16)

No release notes.
