# workflows

Reusable GitHub Actions workflows and composite actions for pnpm repositories with a
two-branch git flow: Conventional Commits, release pull requests, semver tags, GitHub
Releases and Changesets publishing. Nothing is specific to one organization: every
difference is an input or a declared secret.

```
feat/* fix/* chore/* ...  --squash-->  develop  --release PR, merge commit-->  main (tag + Release)
                                          ^                                     |
                                          +------------- back-merge PR ---------+  <-- hotfix/*
```

## How to call it

Copy the files from `templates/`:

| Repository | Files for `.github/workflows/` |
| --- | --- |
| Application | `templates/app/ci.yml`, `templates/app/release.yml`, `templates/common/branch-policy.yml`, optionally `templates/app/stale-branches.yml` |
| Packages (Changesets) | `templates/packages/ci.yml`, `templates/packages/release.yml`, `templates/common/branch-policy.yml` |
| Published by another path | `templates/common/notify-release.yml` |

Also available: `templates/dependabot.yml`, `templates/CODEOWNERS`, `templates/pull_request_template.md`.

If your branches are not `develop` and `main`, change the triggers **and** pass
`development-branch` and `production-branch` to every call that accepts them.

## Requirements

- `pnpm-lock.yaml`, and a pnpm version in `packageManager` or `engines.pnpm` (or the `pnpm-version` input).
- A Node version in `.nvmrc`, `.node-version` or `engines.node` (or the `node-version` input).
- Linux runners.
- **Permissions.** A called workflow never gets more than its caller grants, and GitHub
  rejects the run when a job asks for more. Grant exactly what each table below lists.
- **Actions policy.** An organization that restricts Actions must allow `reebotco/workflows/*`,
  the GitHub-owned actions and, only for the workflows that use them, `changesets/action`
  (`publish-packages.yml`) and `fpicalausa/remove-stale-branches` (`stale-branches.yml`).
- To open pull requests with `GITHUB_TOKEN`, enable "Allow GitHub Actions to create and approve
  pull requests" in the repository or organization.
- Secrets are passed by name. `secrets: inherit` does not cross organizations.

## Versions

- Releases are tagged `v1.x.y`. The tag `v1` moves to the latest compatible release.
- Callers pin `@v1` (or an exact `@v1.x.y` or commit SHA), never `@main`.
- A breaking change (removed or renamed input, new required permission) is a new major, `v2`.
- The workflows here reference the actions of this repository as `@v1`, so a change in
  `actions/` reaches callers only when `v1` moves. Pinning `@v1.x.y` pins the workflow,
  not the actions it uses.

Publishing a release of this repository:

```sh
git tag -a v1.2.0 -m v1.2.0 && git push origin v1.2.0
git tag -f v1 v1.2.0 && git push -f origin v1
```

## Workflows

Every workflow has a `runner` input (default `ubuntu-latest`). For self-hosted runners pass
a label or a JSON array: `'["self-hosted","linux"]'`.

### `ci.yml`

Installs with the frozen lockfile, then lint, format check, type check, test and build.
Permissions: `contents: read`, `packages: read`.

| Input | Type | Default | Description |
| --- | --- | --- | --- |
| `runner` | string | `ubuntu-latest` | Runner label or JSON array |
| `working-directory` | string | `.` | Directory with `package.json` and `pnpm-lock.yaml` |
| `node-version`, `node-version-file`, `pnpm-version` | string | empty | Force the versions; empty reads the repository |
| `run-lint`, `run-format-check`, `run-typecheck`, `run-test`, `run-build` | boolean | `true` | Turn each step on or off |
| `lint-script`, `format-check-script`, `typecheck-script`, `test-script`, `build-script` | string | `lint`, `format:check`, `typecheck`, `test`, `build` | Script names |
| `build-first` | boolean | `false` | Build before the checks |
| `affected-only` | boolean | `false` | In pull requests, type check, test and build only changed workspace packages and dependents |
| `env-vars` | string | empty | `NAME=value` lines, for example build placeholders. Not for secrets |
| `npm-scope` | string | empty | Scope of private packages; empty configures no registry |
| `npm-registry` | string | `https://npm.pkg.github.com` | Registry of that scope |
| `postgres-image` | string | empty | Starts a Postgres service and sets `TEST_DATABASE_URL` |
| `postgres-host` | string | `localhost` | Host of the service as seen by the job |
| `run-audit` | boolean | `false` | Run `pnpm audit` in a separate job |
| `audit-level` | string | `high` | Lowest severity that fails |
| `audit-prod-only` | boolean | `true` | Audit production dependencies only |
| `skip-release-pull-requests` | boolean | `false` | Skip PRs between development and production (needs CI on push to development) |
| `development-branch`, `production-branch` | string | `develop`, `main` | Used by the previous input |
| `timeout-minutes` | number | `30` | Job timeout |

| Secret | Required | Description |
| --- | --- | --- |
| `PACKAGES_TOKEN` | no | Reads private packages. On GitHub Packages the fallback is `GITHUB_TOKEN` |

Outputs: none.

The install step sets `NODE_AUTH_TOKEN`; a committed `.npmrc` should read that variable.
`GITHUB_TOKEN` reads a GitHub package only if the package grants the repository access, and
packages of another organization need a `PACKAGES_TOKEN`.

### `secret-scan.yml`

gitleaks over the commits of a pull request, or the full history on other events. The
release binary is verified by SHA-256. Permissions: `contents: read`.

| Input | Type | Default | Description |
| --- | --- | --- | --- |
| `runner` | string | `ubuntu-latest` | Runner |
| `gitleaks-version` | string | `8.30.1` | Release without `v` |
| `gitleaks-sha256` | string | checksum of 8.30.1 `linux_x64` | Must match the version |
| `gitleaks-sha256-arm64` | string | checksum of 8.30.1 `linux_arm64` | Must match the version |
| `config-path` | string | empty | gitleaks config in the caller repository |
| `timeout-minutes` | number | `10` | Job timeout |

Secrets and outputs: none.

### `branch-policy.yml`

Into production: only from development or `hotfix/*`. Into development and integration
branches: work prefixes, `changeset-release/*`, `dependabot/*`, `renovate/*` and each other
(including production, for back-merges). Other base branches are not checked. Run it on
`pull_request` with `edited` among the types. Permissions: `contents: read`.

| Input | Type | Default | Description |
| --- | --- | --- | --- |
| `runner` | string | `ubuntu-latest` | Runner |
| `development-branch` | string | `develop` | Integration branch |
| `production-branch` | string | `main` | Production branch |
| `integration-branches` | string | empty | Extra integration branches, comma separated (for example `integration`) |
| `branch-prefixes` | string | `feat/`, `fix/`, `chore/`, `docs/`, `test/`, `refactor/`, `ci/`, `perf/`, `build/`, `style/`, `revert/` | Comma separated; replaces the list |
| `check-title` | boolean | `true` | Require a Conventional Commits title |
| `timeout-minutes` | number | `10` | Job timeout |

Secrets and outputs: none.

### `release-pr.yml`

On push to development, opens or updates one pull request into production titled
`release: vX.Y.Z`, with a summary, the changelog and a checklist. Merge it with a merge
commit. Does nothing when there is nothing to release.
Permissions: `contents: read`, `pull-requests: write`.

| Input | Type | Default | Description |
| --- | --- | --- | --- |
| `runner` | string | `ubuntu-latest` | Runner |
| `versioning` | string | `semver-tags` | `none` titles the PR `release: <date>` |
| `development-branch`, `production-branch` | string | `develop`, `main` | Branches |
| `initial-version` | string | `0.1.0` | First version when there is no `v*` tag |
| `timeout-minutes` | number | `10` | Job timeout |

| Secret | Required | Description |
| --- | --- | --- |
| `APP_ID`, `APP_PRIVATE_KEY` | no | GitHub App that authors the pull request |

Outputs: `pull-request-number`, `version`.

### `release.yml`

On push to production, creates the annotated tag `vX.Y.Z` and a GitHub Release. Safe to
re-run. Breaking changes bump major (minor before 1.0), `feat` bumps minor, anything else patch.
Permissions: `contents: write`, `pull-requests: read`.

| Input | Type | Default | Description |
| --- | --- | --- | --- |
| `runner` | string | `ubuntu-latest` | Runner |
| `versioning` | string | `semver-tags` | `none` skips everything |
| `initial-version` | string | `0.1.0` | First version; use the same value as in `release-pr.yml` |
| `timeout-minutes` | number | `10` | Job timeout |
| `control-center-url` | string | empty | Base URL (https) of a control center told about each new release |
| `release-environment` | string | `production` | `production`, `staging` or `preview`, sent to the control center |

| Secret | Required | Description |
| --- | --- | --- |
| `APP_ID`, `APP_PRIVATE_KEY` | no | GitHub App that creates the tag and release |
| `CONTROL_CENTER_KEY` | no | Key of the control center |

With both `control-center-url` and `CONTROL_CENTER_KEY`, a run that creates a release also
reports it (version, tag, previous tag, changelog and release link) as described in
[`notify-release.yml`](#notify-releaseyml). Without them nothing changes. A failed
notification never fails the job.

```yaml
  release:
    permissions:
      contents: write
      pull-requests: read
    uses: reebotco/workflows/.github/workflows/release.yml@v1
    with:
      control-center-url: https://control-center.example.com
    secrets:
      CONTROL_CENTER_KEY: ${{ secrets.CONTROL_CENTER_KEY }}
```

| Output | Description |
| --- | --- |
| `released` | `"true"` only when this run created the release. Check it before deploying |
| `version`, `tag` | `X.Y.Z` and `vX.Y.Z` |
| `previous-tag` | Previous tag, empty on the first release |
| `changelog` | Markdown with commit messages. It is untrusted text: pass it through `env`, never inside `run` |

### `notify-release.yml`

Reports a published version to a control center, for repositories that publish by another
path than `release.yml` (for example after a deployment). Permissions: none.

It sends `POST {control-center-url}/api/v1/releases` with the key in the `x-reebot-key`
header and the JSON body `{version, tag, previousTag?, commitSha, repository, environment,
changelog?, releasedAt, url?}`. Status 200 and 201 are success. Network errors, 408, 429 and
5xx are retried up to 4 times with a growing delay; any other status is not retried.
Redirects are not followed. Only `https://` URLs are accepted (`http://localhost` for tests).

| Input | Type | Default | Description |
| --- | --- | --- | --- |
| `control-center-url` | string | required | Base URL of the control center |
| `version`, `tag` | string | empty | At least one. The other is derived (`v` prefix) |
| `release-environment` | string | `production` | `production`, `staging` or `preview` |
| `previous-tag` | string | empty | Previous release |
| `changelog` | string | empty | Markdown notes, cut to 60000 characters |
| `commit-sha` | string | empty | Released commit; empty uses the commit of the run |
| `url` | string | empty | Link to the release or deployment |
| `fail-on-error` | boolean | `false` | Fail the job on error; otherwise only a warning |
| `runner` | string | `ubuntu-latest` | Runner |
| `timeout-minutes` | number | `10` | Job timeout |

| Secret | Required | Description |
| --- | --- | --- |
| `CONTROL_CENTER_KEY` | no | Key of the control center; without it nothing is sent and a warning is shown |

Outputs: none.

```yaml
  notify:
    needs: deploy
    permissions: {}
    uses: reebotco/workflows/.github/workflows/notify-release.yml@v1
    with:
      control-center-url: https://control-center.example.com
      version: 1.4.0
      release-environment: staging
    secrets:
      CONTROL_CENTER_KEY: ${{ secrets.CONTROL_CENTER_KEY }}
```

### `back-merge.yml`

On push to production, when it has commits development lacks, opens or updates a pull
request back into development. Merge it with a merge commit.
Permissions: `contents: read`, `pull-requests: write`.

| Input | Type | Default |
| --- | --- | --- |
| `runner` | string | `ubuntu-latest` |
| `development-branch`, `production-branch` | string | `develop`, `main` |
| `timeout-minutes` | number | `10` |

Secrets: `APP_ID`, `APP_PRIVATE_KEY` (optional). Outputs: `pull-request-number`.

### `publish-packages.yml`

Changesets flow. Permissions: `contents: write`, `packages: write`, `pull-requests: write`.

| `mode` | What it does |
| --- | --- |
| `auto` (default) | `version-pr` on development (plus `snapshot` if enabled), `publish` on production |
| `version-pr` | Opens or updates the version pull request |
| `snapshot` | Publishes pending changesets under the snapshot dist-tag |
| `publish` | `changeset publish`, with per-package tags and GitHub Releases |
| `version-and-publish` | Single-branch flow |

| Input | Type | Default |
| --- | --- | --- |
| `runner` | string | `ubuntu-latest` |
| `mode` | string | `auto` |
| `development-branch`, `production-branch` | string | `develop`, `main` |
| `snapshot` | boolean | `false` |
| `snapshot-tag` | string | `develop` |
| `working-directory` | string | `.` |
| `node-version`, `node-version-file`, `pnpm-version` | string | empty |
| `npm-registry` | string | `https://npm.pkg.github.com` |
| `npm-scope` | string | empty |
| `build-command` | string | empty |
| `version-command` | string | `pnpm changeset version` |
| `publish-command` | string | `pnpm changeset publish` (no shell: use `build-command` to build) |
| `snapshot-version-command`, `snapshot-publish-command` | string | empty (built from `snapshot-tag`) |
| `pr-title`, `commit-message` | string | `chore: version packages` |
| `timeout-minutes` | number | `30` |

Secrets (optional): `APP_ID`, `APP_PRIVATE_KEY`, `PACKAGES_TOKEN`.
Outputs: `published`, `published-packages`.

### `stale-branches.yml`

Marks inactive branches and deletes them later. **It deletes branches**: run it with
`dry-run: true` first. Branches with open pull requests are kept.
Permissions: `contents: write`, `pull-requests: read`.

| Input | Type | Default |
| --- | --- | --- |
| `runner` | string | `ubuntu-latest` |
| `days-before-branch-stale` | number | `30` |
| `days-before-branch-delete` | number | `15` |
| `exempt-branches-regex` | string | `^(main\|master\|develop)$` |
| `dry-run` | boolean | `false` |
| `timeout-minutes` | number | `15` |

Secrets and outputs: none. Add your own long-lived branches to the regex.

## The GitHub App (recommended)

Pull requests, tags and releases created with `GITHUB_TOKEN` do not trigger other
workflows, so CI does not run on the release, back-merge and version pull requests. Create a
GitHub App with **Contents** and **Pull requests** read and write (webhook off), install it,
and store its ID and private key as `APP_ID` and `APP_PRIVATE_KEY`. Without them the
workflows still run and print a warning.

## Composite actions

| Action | Purpose |
| --- | --- |
| `actions/next-version` | Next version and changelog from Conventional Commits |
| `actions/branch-policy` | Branch and title rules |
| `actions/bot-token` | GitHub App token with fallback to `GITHUB_TOKEN` |
| `actions/setup-pnpm` | Node and pnpm versions of the repository, registry and store cache |
| `actions/notify-release` | Report a published version to a control center |

## Migrating from local version scripts

1. Keep your existing `vX.Y.Z` tags: the next version continues from the highest one reachable
   from production. Tags in other formats are ignored.
2. Without any tag, set `initial-version` (for example the version in `package.json`) in both
   `release-pr.yml` and `release.yml`.
3. Replace your release workflows with `templates/app/release.yml`, then delete the local
   version and changelog scripts.
4. Replace hand written CI jobs with the `ci.yml` call. Map your script names with the
   `*-script` inputs and move non secret build variables to `env-vars`.
5. Update required status checks in branch protection: a called job is reported as
   `<caller job> / <job name>`, for example `ci / Lint, types, tests and build`.
6. The release pull request must be merged with a merge commit.

Not covered: deployments, image builds and `changeset status` checks stay in the caller.

## Developing this repository

```sh
node --test "actions/**/*.test.mjs"   # Node 22 or later
actionlint
find templates -name '*.yml' ! -name dependabot.yml -print0 | xargs -0 actionlint
```
