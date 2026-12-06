---
title: Releasing packages
section: Guides
order: 70
---

# Releasing Packages

The monorepo publishes `@stallforge/contracts`, `@stallforge/plugin-sdk`, and `@stallforge/cli` to npm. Private packages (`@stallforge/runtime`, `@stallforge/database-postgres`, `@stallforge/plugin-template`, `@stallforge/docs`, and workspace core plugins) set `private` to `true` and never publish to npm. The CLI carries its own copy of the plugin template in `packages/cli/template`, so an installed CLI needs no other package; after changing `templates/plugin-template`, run `npm run templates:write -w @stallforge/cli` (the CLI tests fail while the copy is out of date).

Publishing runs only from `.github/workflows/release.yml` on GitHub-hosted runners using npm trusted publishing (OIDC), gated by a dry-run stage and a protected `release` environment requiring maintainer approval. No long-lived npm token or `NODE_AUTH_TOKEN` secret sits in the repository.

## Checked npm Trusted Publishing Rules

All rules below were verified against npm documentation on 2026-12-06:

- **Required npm and Node versions** require npm CLI `11.5.1` or later and Node `22.14.0` or higher (`11.15.0` or later for `npm trust` or staged publishing). Sources are [Trusted publishing for npm packages](https://docs.npmjs.com/trusted-publishers/) and [npm-trust](https://docs.npmjs.com/cli/v11/commands/npm-trust/).
- **Required workflow permission** demands `id-token: write` alongside `contents: read` on a GitHub-hosted runner; self-hosted runners are unsupported. Source is [Trusted publishing for npm packages](https://docs.npmjs.com/trusted-publishers/).
- **Exact workflow and environment matching** binds the npm trusted publisher configuration to the exact case-sensitive GitHub organization or user, repository name, workflow filename (`release.yml`), and GitHub deployment environment name (`release`), plus matching `repository.url` in `package.json`. npm validates these fields only at publish time (`ENEEDAUTH` on mismatch) and expires an unused trusted publisher after 2 days. Source is [Trusted publishing for npm packages](https://docs.npmjs.com/trusted-publishers/).
- **First publish of a new package name** requires creating the package on npm first with a manual `npm publish --access public` (with 2FA enabled) before configuring trusted publishing and disallowing tokens. Sources are [npm-trust](https://docs.npmjs.com/cli/v11/commands/npm-trust/), [Creating and publishing scoped public packages](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages), and [Staged publishing for npm packages](https://docs.npmjs.com/staged-publishing/).

## Manage Versions With Changesets

Changesets manages independent versions across published packages (`.changeset/config.json`, `baseBranch` set to `main`, `access` set to `public`):

1. Add a changeset with `npx changeset` whenever you change a published package before merging to `active-dev`, keeping YAML frontmatter between `---` lines.
2. Run `npx changeset version` on `active-dev` when preparing a release, review version bumps and changelogs, and commit the result.
3. Run the verification checks in [Testing and Verification](testing.md) and the release checks below, then promote `active-dev` to `main` via a signed pull request.

## Inspect the Release Workflow Stages

`.github/workflows/release.yml` runs only via manual `workflow_dispatch` with top-level `contents: read` permission:

1. `guard` verifies `GITHUB_REF` equals `refs/heads/main`, failing if dispatched from `active-dev` or another branch.
2. `verify` invokes `.github/workflows/ci.yml` with read-only permissions.
3. `dry-run` checks out with `persist-credentials: false`, installs with `npm ci --ignore-scripts`, runs `node scripts/check-publish.mjs` and `npx --no-install changeset status`, and runs `npm publish --dry-run --ignore-scripts` in `packages/contracts`, `packages/plugin-sdk`, and `packages/cli`.
4. `publish` runs after `dry-run` only when `vars.RELEASE_ENABLED == 'true'`, requires approval on the protected `release` environment, requests `contents: read` and `id-token: write`, installs `npm@11.6.2`, installs dependencies with `npm ci --ignore-scripts`, and runs `npx --no-install changeset publish`.

## Handle Provenance on Private Versus Public Repositories

npm trusted publishing generates provenance automatically only when publishing a public package from a public repository. `.github/workflows/release.yml` sets `NPM_CONFIG_PROVENANCE` from <span v-pre>`${{ vars.PUBLISH_PROVENANCE == 'true' }}`</span>, defaulting to `false` when unset. Leave `PUBLISH_PROVENANCE` unset and keep `publishConfig.provenance` set to `false` while the repository is private; once the repository becomes public, set `PUBLISH_PROVENANCE` to `true` and update `publishConfig.provenance` to `true`.

## Run Local Tarball and Workflow Checks

Run both local release checks before promoting to `main`:

```bash
npm run publish:check
npm run workflows:lint
```

`npm run publish:check` (`scripts/check-publish.mjs`) runs `npm pack --dry-run --json --ignore-scripts` offline in every public workspace package and verifies:

- Every file and folder listed in `exports`, `bin`, `main`, `types`, and `files` enters the tarball.
- `README.md` and a `license` field or license file are included.
- Paths under `test/`, `tests/`, or `fixtures/` stay excluded unless explicitly listed in `files` (`@stallforge/contracts` includes `fixtures`).
- No `.env*`, `*.pem`, `*.key`, `.tmp/`, `node_modules/`, or file over 2 MiB enters the tarball.
- `publishConfig.access` is `public`, `repository.url` matches `git+https://github.com/<owner>/<repo>.git` with matching `directory`, and all dependencies use exact versions.
- `publishConfig.provenance` is `false` by default, or `true` when invoked with `-- --public`.

`npm run workflows:lint` (`scripts/lint-workflows.mjs`) runs `actionlint` and `zizmor` across `.github/workflows/release.yml` and `.github/workflows/pages.yml` (or passed workflow paths), exiting `0` on clean checks, `1` on findings, and `2` with `NOT RUN` when either tool is missing. See [Testing and Verification](testing.md) and [Start Here](start-here.md) for the remaining repository checks.

## Configure Hosted Publishing and Run First Release

After promoting `active-dev` to `main`, complete these steps in order:

1. Create a GitHub deployment environment named `release` under repository Settings and add yourself as a required reviewer.
2. Under Actions Variables, leave `PUBLISH_PROVENANCE` unset while private and set `RELEASE_ENABLED` to `true` when ready to publish.
3. Run `npm view <name>` for `@stallforge/contracts`, `@stallforge/plugin-sdk`, and `@stallforge/cli`; if any package does not exist on npm yet, run one manual `npm publish --access public` from that package folder with 2FA enabled.
4. On npmjs.com under Package Settings for each of those three packages, configure a GitHub Actions Trusted Publisher (`stallforge`, `stallforge-monorepo`, `release.yml`, `release`) and require 2FA while disallowing tokens.
5. Dispatch the `release` workflow on `main` within 2 days, wait for `guard`, `verify`, and `dry-run` to pass, approve the `release` deployment, and confirm published versions with `npm view`.
