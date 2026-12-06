---
title: Releasing packages
section: Guides
order: 70
---

# Releasing packages

The monorepo publishes three packages to npm: `@stallforge/contracts`, `@stallforge/plugin-sdk`, and `@stallforge/cli`. Private packages (`@stallforge/runtime`, `@stallforge/database-postgres`, `@stallforge/plugin-template`, `@stallforge/docs`, and workspace core plugins) have `private: true` and are never published to npm.

Publishing runs only from `.github/workflows/release.yml` on GitHub-hosted runners using npm trusted publishing (OIDC), behind a dry-run stage and a protected GitHub environment that requires maintainer approval. No long-lived npm token or `NODE_AUTH_TOKEN` secret is stored anywhere in the repository.

## Facts checked against the npm documentation

- **Required npm and Node versions:** npm trusted publishing (OIDC) requires npm CLI `11.5.1` or later and Node `22.14.0` or higher. Running `npm trust` CLI commands or `npm stage publish` requires npm CLI `11.15.0` or later. Source: [Trusted publishing for npm packages](https://docs.npmjs.com/trusted-publishers/) and [npm-trust](https://docs.npmjs.com/cli/v11/commands/npm-trust/), fetched 2026-12-06.
- **Required workflow permission:** The GitHub Actions job that runs publish commands must declare `id-token: write` (together with `contents: read`) and run on a GitHub-hosted runner so GitHub can issue an OIDC token; self-hosted runners are not supported. Source: [Trusted publishing for npm packages](https://docs.npmjs.com/trusted-publishers/), fetched 2026-12-06.
- **Exact workflow filename and environment match:** A trusted publisher entry on npmjs.com binds to the exact, case-sensitive GitHub organization or user, repository name, workflow filename (filename only with `.yml` or `.yaml` extension under `.github/workflows/`, here `release.yml`), and GitHub deployment environment name (`release`). `repository.url` in `package.json` must match the repository. npm does not validate the configuration when saved (mismatches fail with `ENEEDAUTH` at publish time), and a new trusted publisher expires if no successful publish validates it within 2 days. Source: [Trusted publishing for npm packages](https://docs.npmjs.com/trusted-publishers/), fetched 2026-12-06.
- **First publish of a package name that does not exist yet:** Configuring a trusted publisher on npmjs.com or through `npm trust` requires that the package already exists on the npm registry. If a package name has never been published, a maintainer must create it on the registry first with a one-time manual `npm publish --access public` (with 2FA enabled) before configuring the trusted publisher entry and disallowing tokens. Source: [npm-trust](https://docs.npmjs.com/cli/v11/commands/npm-trust/), [Creating and publishing scoped public packages](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages), and [Staged publishing for npm packages](https://docs.npmjs.com/staged-publishing/), fetched 2026-12-06.

## Choosing versions with Changesets

Versions are managed independently per package with Changesets (`.changeset/config.json`, `baseBranch: "main"`, `access: "public"`):

1. When a change touches a published package, add a changeset with `npx changeset` before merging to `active-dev`. Keep valid YAML frontmatter delimited by `---` on both sides.
2. When preparing a release on `active-dev`, run `npx changeset version` to bump the affected package versions and update changelogs, then review and commit the changes.
3. Run the local gates described in [Testing and verification](testing.md) together with the local release checks below, then promote `active-dev` to `main` via a signed pull request.

## Release workflow stages

`.github/workflows/release.yml` is triggered manually (`workflow_dispatch`) only and sets top-level `permissions: contents: read`:

1. **`guard`**: verifies `GITHUB_REF` equals `refs/heads/main`, failing if dispatched from `active-dev` or any other branch.
2. **`verify`**: calls the reusable verification workflow `.github/workflows/ci.yml` with read-only permissions.
3. **`dry-run`**: runs after `verify` with `contents: read` only, checks out with `persist-credentials: false`, installs with `npm ci --ignore-scripts`, runs `node scripts/check-publish.mjs`, checks `npx --no-install changeset status`, and runs `npm publish --dry-run --ignore-scripts` in `packages/contracts`, `packages/plugin-sdk`, and `packages/cli`.
4. **`publish`**: runs after `dry-run` only when `vars.RELEASE_ENABLED == 'true'`, targets the protected `environment: release` (requiring the owner's approval), raises permissions to `contents: read` and `id-token: write`, installs `npm@11.6.2` and `npm ci --ignore-scripts`, and runs `npx --no-install changeset publish`. No other job holds `id-token: write`.

## Provenance and private repositories

npm trusted publishing generates provenance automatically only when publishing a public package from a public repository; provenance generation is not supported while the repository is private.

In `.github/workflows/release.yml`, `NPM_CONFIG_PROVENANCE` is set from <span v-pre>`${{ vars.PUBLISH_PROVENANCE == 'true' }}`</span>, so it defaults to `false` whenever the repository variable `PUBLISH_PROVENANCE` is unset. Keep `PUBLISH_PROVENANCE` unset and `publishConfig.provenance` set to `false` in each package manifest until the repository becomes public. Once the repository is public, set `PUBLISH_PROVENANCE` to `true` and set `publishConfig.provenance` to `true`.

## Tarball and workflow checks

Run both local checks before promoting a release to `main`:

```bash
npm run publish:check
npm run workflows:lint
```

`npm run publish:check` (`scripts/check-publish.mjs`) runs `npm pack --dry-run --json --ignore-scripts` offline in every non-private workspace package and checks that:

- every file and folder declared in `exports` (all conditions and subpaths), `bin`, `main`, `types`, and `files` that exists in the package is included in the tarball;
- `README.md` and a `license` field or license file are present;
- no file under `test/`, `tests/`, or `fixtures/` is packed unless that folder is listed on purpose in `files` (`@stallforge/contracts` lists `fixtures`);
- no `.env*`, `*.pem`, `*.key`, `.tmp/`, `node_modules/`, or file larger than 2 MiB enters the tarball;
- `publishConfig.access` is `public`, `repository.url` is `git+https://github.com/<owner>/<repo>.git` with matching `directory`, `license` is present, and all dependencies are pinned to exact versions;
- `publishConfig.provenance` is `false` by default, or `true` when invoked with `-- --public`.

`npm run workflows:lint` (`scripts/lint-workflows.mjs`) runs `actionlint` and `zizmor` over `.github/workflows/release.yml` and `.github/workflows/pages.yml` (or any workflow paths passed as arguments). It exits `0` when both tools report no findings, `1` on findings, and `2` with `NOT RUN` when either tool is missing. See [Testing and verification](testing.md) for the rest of the repository gate commands and [Start here](start-here.md) for local environment setup.

## Owner hosted setup and first publish

Perform these steps in order once `active-dev` has been promoted to `main`:

1. **Create the GitHub environment:** In GitHub repository settings under **Environments**, create an environment named `release` and add yourself as a required reviewer.
2. **Set repository variables:** Under **Settings -> Secrets and variables -> Actions -> Variables**, leave `PUBLISH_PROVENANCE` unset while the repository is private, and set `RELEASE_ENABLED` to `true` when ready to run a release.
3. **Ensure each package exists on npm:** Check whether `@stallforge/contracts`, `@stallforge/plugin-sdk`, and `@stallforge/cli` already exist on npm with `npm view <name>`. If any package name does not exist yet on the registry, run a one-time manual `npm publish --access public` from that package folder with 2FA so npm creates the package settings page.
4. **Configure trusted publishers on npmjs.com:** For each of `@stallforge/contracts`, `@stallforge/plugin-sdk`, and `@stallforge/cli`, open **Package Settings -> Trusted Publisher -> GitHub Actions** and enter:
   - Organization or user: `stallforge`
   - Repository: `stallforge-monorepo`
   - Workflow filename: `release.yml`
   - Environment name: `release`
   Under **Publishing access**, select **Require two-factor authentication and disallow tokens**.
5. **Run the release workflow within 2 days:** On GitHub Actions, run the `release` workflow on branch `main`. Wait for `guard`, `verify`, and `dry-run` to pass, then approve the `release` environment deployment prompt so `publish` finishes via OIDC. Verify the published versions with `npm view @stallforge/contracts version`, `npm view @stallforge/plugin-sdk version`, and `npm view @stallforge/cli version`.
