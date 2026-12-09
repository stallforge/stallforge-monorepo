---
title: Publish a plugin to the registry
section: Plugins
order: 91
---

# Publish a Plugin to the Registry

The registry repository is the source of truth for listed plugins. Contributors add one plugin by opening a pull request that adds one small pointer file. CI rebuilds every listed version from the pinned source, builds the signed index, and publishes static files to GitHub Pages. Nothing in this guide creates a repository or a private key for you.

For the trust model see [Plugin registry](registry.md). For the offline root key and CI signing key ceremony see [Registry key ceremony](registry-keys.md).

## For contributors

### Add a pointer file

Create `entries/<plugin-name>.json` in the registry repository (lower-case name, digits and hyphens). Example:

```json
{
  "format": 1,
  "name": "payment-x",
  "repository": "https://github.com/acme/payment-x",
  "versions": [
    {
      "version": "1.2.0",
      "tag": "v1.2.0",
      "commit": "0123456789abcdef0123456789abcdef01234567",
      "path": "packages/plugin"
    }
  ]
}
```

Rules:

- `repository` is an https URL on github.com, gitlab.com, or codeberg.org
- `commit` is 40 lower-case hex characters and must match the tag
- optional `path` is a relative folder inside the repository (no `..`)
- do not edit `reviews/`, `reviewers.json`, `keys/`, workflows, or `package.json` in the same pull request

### Open a pull request

Open a pull request against `main`. The `gate` workflow runs with a read-only token and no secrets. It never uses `pull_request_target`. Read the gate report on the pull request checks tab.

The gate checks every version in every pointer file: source pin, manifest, two clean builds, capabilities, imports, license, dependency audit, slot suites, file policy, and version immutability. It then runs the review check. Entries that still need a human review are blocked until a maintainer record exists.

### What review means

A maintainer reads the code at the exact commit and adds a record under `reviews/`. The `reviewed` label in the signed index comes only from those records. You cannot set the label yourself.

### Publish a new version

Append a new object to `versions` in your pointer file and open another pull request. A published version never changes: never move a tag or rewrite a commit that is already listed.

## For maintainers

1. Read the plugin code at the exact commit in the pointer.
2. Add or update `reviews/<name>.json` with a record whose `version`, `commit`, and `reviewer` match. Your GitHub handle must appear in `reviewers.json`.
3. CODEOWNERS protects `reviews/`, `reviewers.json`, `keys/`, workflows, and the package lock. Required code-owner review on `main` is an owner setting.
4. Run `stallforge-registry review check --entries built --reviews reviews --reviewers reviewers.json` (after prepare) to see which entries still need a record. The command prints one line per entry and a summary.

A record counts only when the reviewer is listed, the version and commit match, and `at` is not in the future. A record never carries over to another version or commit.

## Rebuild With No Network

Before the signing job starts, the registry builds every plugin version a second time from its tagged source and compares the result with the entry it is about to sign. The second build has no network, no secrets, no child processes and no workers. The hash of the rebuilt `index.mjs` must equal the hash in the prepared entry. A hash that differs stops publishing, and the failure line names both hashes.

### What Runs and in Which Order

1. `stallforge-registry rebuild fetch --entries entries --prepared built --out rebuild-work` clones each version at its pinned commit, checks that the checked-out commit equals the pin, and installs the locked dependencies with install scripts off. This step has network access and runs before any isolation. The dependencies are the ones the gate audit already checked. The command writes `rebuild-work/rebuild-plan.json`.
2. `stallforge-registry rebuild run --plan rebuild-work/rebuild-plan.json --out rebuilt --require-os-isolation` builds each version in an isolated process, computes the hash from the files the build wrote, and compares it with the hash in the prepared entry.

The command prints one line per version, `ok <name> <version> <hash>` or `fail <code> <name> <version> <detail>`, then a summary. It reports every problem in one run and exits non-zero when any version fails. A version that the published index already lists with the same hash is still rebuilt on every run, and its line ends with `unchanged`.

### The Two Layers

The first layer is the Node permission model on the build process. The process starts with exactly these grants and no others:

- read access to the source folder, to the folder that holds the installed tools, and to the one file that starts the build
- write access to one output folder, which is a subfolder of the source folder (the bundler writes scratch files there and reads them back)
- native addons, because the pinned bundler loads one

It has no network, no child process, no worker and no WASI access, and it starts with an empty environment. A test pins this argument list and fails when a grant is added without the test changing.

The second layer is a network namespace around the whole rebuild step in CI. `unshare --net` starts the command with only a down loopback interface, and `setpriv` drops the process to the unprivileged runner user before any plugin-derived code is read. `env -i` leaves the process with the `PATH` variable only.

Both layers are guardrails. They make a silent network use in a build visible and blocked. The permission flags are a seat belt, not a sandbox, and they do not hold against hostile code. The namespace removes the network from the step, and nothing more.

### What the Controls Prove

Each run proves the isolation instead of assuming it:

- Before it builds, the isolated process tries a network connection, a name lookup, a fetch, a child process, a worker, a read outside its folders and a write outside its folder. It also counts its environment variables. Every attempt must be denied and the count must be zero, or the version fails with `isolation_failed` and the build is discarded.
- With `--require-os-isolation`, the parent first tries to connect to two public addresses. If either connects, the whole run fails with `isolation_failed` before any build starts. Without the flag, the run prints one line saying the check was skipped.
- The parent never trusts a number the build reports. It recomputes the hash from the bundle files and checks them against the registry entry the build wrote.

### When the Hash Differs

A `rebuild_mismatch` means the same tagged source produced different bytes when built with nothing but the source. Make the build reproducible:

- commit the lockfile and build from it
- keep timestamps out of the output
- keep absolute paths out of the output
- keep anything that reads the network or the environment out of the build

Publish a new version after the fix. A published version is never replaced. A `rebuild_failed` line carries the first line of the build error.

### Dropping the Rebuild

The rebuild is one job in the `publish` workflow, and the `sign` job lists it in `needs`. To drop it, delete the `rebuild` job, remove it from the `needs` list of `sign`, and delete the matching steps in the `gate` workflow. Nothing else in the registry depends on it.

## For the registry owner

This checklist creates nothing by itself. Do the steps on GitHub and on an offline machine. Link every key step to [Registry key ceremony](registry-keys.md).

1. Create the public repository named `registry` under the project organization.
2. Render the template with `stallforge-registry init --out <folder> --org <org>`, then push it as the first signed commit with a sign-off line.
3. In repository settings, set Pages to deploy from GitHub Actions.
4. Create the environment `registry-signing` with required reviewers set to the maintainers; restrict it to the `main` branch.
5. Protect `main`: pull request required, the `gate` check required, review from code owners required, no force pushes, signed commits.
6. Turn on secret scanning with push protection.
7. Generate the root key pair offline following the [key ceremony](registry-keys.md); keep the private half offline; commit only the public key into the runtime root key list through a normal pull request.
8. Generate the CI signing key pair, certify it with the root key, store the signing private key as the environment secret `SIGNING_KEY_PEM` of `registry-signing` only, and commit `keys/signing-key.json` and its signature file to the registry repository. Never commit a private key.
9. Publish the tools package once through the monorepo release workflow, then set its exact version in the registry repository `package.json` and commit the lockfile.
10. Run the `publish` workflow by hand, approve the `registry-signing` environment, then run `stallforge-registry index verify` against the live site with the committed root key.
11. Renew the CI signing certificate with the offline root key at least 14 days before it expires. Put a calendar reminder on that date. Weekly re-sign (Monday) keeps the index from expiring while the repository is idle.

If the project name is not final, stop before step 1.

## Commands used by the registry repository

Render a fresh repository folder (no network):

```bash
stallforge-registry init --out ./registry --org <org>
```

Build the unsigned site from prepared entries, then sign it (the private key is a file path only; never from the environment):

```bash
stallforge-registry site build --built built --reviews reviews --reviewers reviewers.json --signing-key-id <id> --out site
stallforge-registry site sign --site site --signing-key /secure/signing.pem --cert keys/signing-key.json --cert-sig keys/signing-key.json.sig --root-keys keys/root-keys.json
```
