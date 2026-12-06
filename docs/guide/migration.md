---
description: 'Upgrade notes per version: when SQL adapters (pg, mysql) need init re-run, and behavior changes in past releases.'
---

# Migration guide

## Upgrading to v1.6

**All SQL storage adapters (`pg`, `mysql`) require re-running `init` to apply schema updates** (add parametrize tests support, grep based filtering)

## Upgrading to v1.4

**All SQL storage adapters (`pg`, `mysql`) require re-running `init` to apply schema updates** (adds the `shards` column to the test runs table).

## Upgrading to v1.3

**SQL storage adapters (`pg`, `mysql`) require re-running `init` to apply schema updates.**

## v1.3.3 Updates

`webServer` is now fully supported.
`repeatEach` is now properly handled: status is considered as `Passed` when any of the repeats is successful.

## v1.4.1 Updates

`globalSetup`, `globalTeardown`, and `dependencies` are now fully supported. Be aware that `globalSetup`/`globalTeardown` run once per shard - a dedicated setup/teardown step is preferred. Report any anomalies as an issue.
