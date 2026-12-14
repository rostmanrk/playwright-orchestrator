# Changelog

## [1.10.0](https://github.com/rostmanrk/playwright-orchestrator/compare/v1.9.0...v1.10.0) (2026-12-14)


### Features

* **mysql:** add --server-public-key and --allow-public-key-retrieval ([0fa2d72](https://github.com/rostmanrk/playwright-orchestrator/commit/0fa2d722b06a689bc971db27a9f37fad7fc16f1f))


### Bug Fixes

* **core:** finish the shard when interrupted during setup or teardown ([ed4ea86](https://github.com/rostmanrk/playwright-orchestrator/commit/ed4ea863393422c37be7d41f04f061f70f9bc928))
* **core:** identify serial children by their title path ([80c819c](https://github.com/rostmanrk/playwright-orchestrator/commit/80c819ca86c959bc8e81c53211caba03bc2d1981))
* **core:** identify serial children by their title path ([6143ed2](https://github.com/rostmanrk/playwright-orchestrator/commit/6143ed2743a2637d369ef9b10407f3639a7115ab))
* **core:** include the entry's test ID in the child key ([5f9268f](https://github.com/rostmanrk/playwright-orchestrator/commit/5f9268f81c7a289e7addad85b4dc60cf284ee046))
* **core:** key serial children by title path array ([47fef5f](https://github.com/rostmanrk/playwright-orchestrator/commit/47fef5f7261ddc4aea4102e281f71df88a33f141))
* **core:** match adapter peer ranges to the released version ([4c3f808](https://github.com/rostmanrk/playwright-orchestrator/commit/4c3f808f2cedd5201d8c62196b1757d37290fae8))
* **core:** report a test report event that cannot be handled ([e6c13f1](https://github.com/rostmanrk/playwright-orchestrator/commit/e6c13f169e07f314ee488b7665b15cc1f8fa5ff2))
* **core:** retry removing a test list left behind on exit ([0d9dd9d](https://github.com/rostmanrk/playwright-orchestrator/commit/0d9dd9db4ad96de4fa89a58bdcf77ee5fe5762d9))
* **core:** retry removing the output folder when shards share it ([9c65c79](https://github.com/rostmanrk/playwright-orchestrator/commit/9c65c7947ff47286ddb5a5ecaa09f5cdba5aa3d6))
* **core:** return no annotations for a serial suite without tests ([74e07bd](https://github.com/rostmanrk/playwright-orchestrator/commit/74e07bd19242b4aea7933083f80f4dbc7aa1d87c))
* **core:** run global teardown when a teardown project fails ([b195eb5](https://github.com/rostmanrk/playwright-orchestrator/commit/b195eb551a6be0796b830ebbb5f50602fcf99758))
* **core:** say when a test did not report because the shard was interrupted ([e392633](https://github.com/rostmanrk/playwright-orchestrator/commit/e3926332046812eb60fe231cd0b0d6eb954f7f98))
* **core:** show settled children by their display name ([ddaa9ae](https://github.com/rostmanrk/playwright-orchestrator/commit/ddaa9aedb35f7eebecf8bdd94225bf1c7bc066fa))
* **core:** type report events with only the fields the reporter sends ([0f71c42](https://github.com/rostmanrk/playwright-orchestrator/commit/0f71c42d9ae8abfc45867946ab2f92af90d92f80))
* **deps:** dedupe Playwright to 1.66.0 across the workspace ([8f9ed9e](https://github.com/rostmanrk/playwright-orchestrator/commit/8f9ed9e13f2dc44f603ab445069a548eb0d2b448))
* **dynamo-db:** filter claims by project on the stored meta ([ad4a475](https://github.com/rostmanrk/playwright-orchestrator/commit/ad4a475b00b582673e4a010e45dd6a40adf92414))
* **file:** lock the history file when create adds tests ([401364d](https://github.com/rostmanrk/playwright-orchestrator/commit/401364d0f553e541e42eced153a9407c302fe0e6))
* **file:** reject claimed file access without the queue lock ([8e35f67](https://github.com/rostmanrk/playwright-orchestrator/commit/8e35f67d1bf888459f88215da37110291ce9c760))
* **mongo:** upgrade mongodb driver to v7 ([6494660](https://github.com/rostmanrk/playwright-orchestrator/commit/6494660601ab78f853672d551dd7d5762e4ce4b5))
* **mongo:** upgrade mongodb driver to v7 and share dependency versions through a pnpm catalog ([94cfbb3](https://github.com/rostmanrk/playwright-orchestrator/commit/94cfbb382686818e809d84e341031ac7f47e1205))
* **mysql:** break history ties by id when trimming the window ([04fcfd6](https://github.com/rostmanrk/playwright-orchestrator/commit/04fcfd6f11c1ab756303063eeab321cf324a7e24))
* **mysql:** stop parallel creates deadlocking on new tests ([8a0bae8](https://github.com/rostmanrk/playwright-orchestrator/commit/8a0bae8f5a9d280d6692804ec2f1380c76b57f66))
* **pg,mysql,dynamo-db:** report only tests with a saved result ([3897098](https://github.com/rostmanrk/playwright-orchestrator/commit/3897098c205d7f1a1314ccb06b8d3c3d179c86e1))
* **pg,mysql:** set run status on finishShard for a reused shard id ([89b9d28](https://github.com/rostmanrk/playwright-orchestrator/commit/89b9d28fed5cca660657d7c88f8b0f6dc750a28e))
* **pg:** insert each new test name once ([5aff30a](https://github.com/rostmanrk/playwright-orchestrator/commit/5aff30a9b7027af2e660fdbe0209b36fc81a0376))
* **redis,dynamo-db:** keep never-claimed tests in repeat-run counters ([e6d8c67](https://github.com/rostmanrk/playwright-orchestrator/commit/e6d8c6720799158fd2f1bcd957137bb16e59e3f8))
* **redis:** queue a repeat run longest EMA first ([7a972a3](https://github.com/rostmanrk/playwright-orchestrator/commit/7a972a321bbd2516c3ea71c90888b786684a32c0))
* **redis:** sort a repeat-run queue by creation order ([0bd6952](https://github.com/rostmanrk/playwright-orchestrator/commit/0bd695263061b59e3820dd04ca684079d2082a2e))
* requeue failed tests saved after the run finished ([29aec73](https://github.com/rostmanrk/playwright-orchestrator/commit/29aec730adc160d9f9864d066b3839d114097290))
* requeue failed tests saved after the run finished ([bcf32d1](https://github.com/rostmanrk/playwright-orchestrator/commit/bcf32d1acce1f110c459db13042a1b78c702ff4a))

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
