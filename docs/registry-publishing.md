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
