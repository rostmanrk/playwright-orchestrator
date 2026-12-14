---
description: 'How maintainers release Playwright Orchestrator: release-please opens a release PR from Conventional Commits, and merging it publishes to npm and deploys the docs.'
---

# Releasing

Releases are made by [release-please](https://github.com/googleapis/release-please). All packages share one version and one tag, such as `v1.10.0`.

## How a release happens

1. Pull requests are merged to `main`. Their commits follow [Conventional Commits](https://www.conventionalcommits.org/).
2. On every push to `main`, release-please updates one open pull request titled `chore: release <version>`. It bumps the version in the root `package.json` and in every package listed in `extra-files` of `release-please-config.json`, and adds the new commits to `CHANGELOG.md`, which the [changelog](../changelog.md) page shows.
3. Merging that pull request creates the `v<version>` tag and the GitHub release.
4. The same `publish.yml` run then publishes every package to npm from the tag, and calls `docs.yml` to deploy this site from it.

## How the version is chosen

| Commits since the last release                       | Bump  |
| ---------------------------------------------------- | ----- |
| A `!` after the type, or a `BREAKING CHANGE:` footer | major |
| `feat`                                               | minor |
| `fix`, `perf` or `revert`                            | patch |

From 1.10.0 on, only these types appear in the changelog. Commits of other types, such as `docs`, `ci` or `chore`, do not start a release on their own. Merge commits are ignored, so the subjects of the commits inside a pull request are what the changelog shows. Entries up to 1.9.0 were copied from the GitHub release notes and list every merged pull request, whatever its type.

To release a specific version, merge a commit to `main` with a `Release-As` footer:

```text
chore: release 2.0.0

Release-As: 2.0.0
```

## Workflow

Everything runs in `publish.yml` with the default `GITHUB_TOKEN`, so no secret is stored. Releases made with that token do not start other workflows, which is why publishing and the docs deployment are jobs of the same run rather than workflows of their own. npm publishes through trusted publishing, which is tied to the `publish.yml` file name.

The release pull request does not run the pull request checks on its own, and every update release-please pushes to it leaves them stale. Close and reopen it right before merging to run them.

Docs changes merged to `main` reach the site with the next release. To publish them sooner, run the Docs workflow manually from `main`.

If publishing fails after the release was created, re-run the failed jobs of that `publish.yml` run.

Configuration lives in `release-please-config.json`. `.release-please-manifest.json` holds the last released version; release-please updates it.
