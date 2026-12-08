# `@stallforge/registry-tools`

Maintainer CLI for the signed plugin registry: generate Ed25519 keys, certify a short-lived CI signing key, build a canonical index from entry files, sign or verify the published chain, prepare bundles from source pointers, run the automated listing gate, build and sign the Pages site, and render the registry repository template. Plugin authors do not need this package; use the author CLI to develop a plugin.

Binary: `stallforge-registry`.

## Commands

- `keys generate --out <dir> --id <name>` — write a private PEM (`0600`) and a public key file; refuses a git work tree and a non-empty folder; never prints the private key
- `keys certify --root-key <pem> --root-id <id> --signing-public <file> --key-id <id> --days <n> --out <dir>` — write `signing-key.json` and `signing-key.json.sig`
- `index build --entries <dir> --out <dir> --signing-key-id <id> [--reviews <dir> --reviewers <file>] [--previous <index.json>] [--lifetime-days 14]` — write canonical `index.json` bytes; with review inputs, refuse entries that still need a human review
- `index sign --index <file> --signing-key <pem> --cert <signing-key.json> --cert-sig <file> --root-keys <root-keys.json>` — write `index.json.sig` and verify the chain before success
- `index verify --dir <dir> --root-keys <file> [--last-version n]` — run the shared chain verifier on a directory
- `entries prepare --pointer <file> --version <v> --work <dir> --out <dir> [--previous <index.json>]` — shallow-fetch the pinned commit, build the bundle twice, write the bundle folder and a `.entry.json`
- `entries prepare-all --entries <dir> --work <dir> --out <dir> [--previous <index.json>]` — prepare every version in every pointer file; exits non-zero if any version failed
- `gate run --pointer <file> --version <v> --work <dir> [--previous <index.json>] [--format text|json]` — prepare then run the ten gate checks; exits 0 only on pass
- `gate run-all --entries <dir> --work <dir> [--previous <index.json>] [--format text|json]` — run the gate for every pointer version; prints failures grouped by plugin and exits non-zero if any failed
- `review check --entries <dir> --reviews <dir> --reviewers <file> [--previous <index.json>]` — one line per entry showing what needs a maintainer review; exits 1 when any entry is blocked
- `site build --built <dir> --reviews <dir> --reviewers <file> --signing-key-id <id> --out <dir> [--previous <index.json>]` — write unsigned `index.json` and content-addressed `blobs/<sha256>`
- `site sign --site <dir> --signing-key <pem> --cert <file> --cert-sig <file> --root-keys <file>` — sign the index, copy the certificate files, and verify the chain and every blob; the private key is read only from the given file path
- `init --out <dir> --org <org> [--repo registry] [--tools-version <v>]` — render the registry repository template into an empty folder (no network)

Depends only on workspace packages (`@stallforge/contracts`, `@stallforge/cli`, `@stallforge/plugin-sdk`). No third-party runtime dependency. No command reads `process.env` for a key or a path. Process starting (`git`, `npm`) lives in one module and never uses a shell.

See `docs/registry-keys.md` for the key ceremony, `docs/registry-publishing.md` for contributor and owner steps, and `docs/registry.md` for the trust model.

## Registry repository

`init` renders a ready-to-push registry repository: pointer `entries/`, maintainer `reviews/`, pinned Actions workflows (`gate` on pull requests with no secrets; `publish` splits build, sign, and Pages deploy so only the `registry-signing` environment can read the signing key), CODEOWNERS, and contributor docs. After prepare-all, `site build` assembles the unsigned site and `site sign` is the only command that touches the private key file. The owner still creates the GitHub repository, enables Pages, runs the offline key ceremony, and stores `SIGNING_KEY_PEM` in the protected environment.

## Source pointer format

Contributors add one small JSON file per plugin under `entries/<name>.json`. The registry CI turns each pinned version into a bundle and an index entry; the author hosts nothing.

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

- `repository` is an https URL on `github.com`, `gitlab.com`, or `codeberg.org`
- `commit` is 40 lower-case hex characters; `tag` must resolve to that commit
- `path` is optional and must be a relative folder inside the repository (no `..`, no leading `/`)
- at most 200 versions in one file

## Maintainer review records

The `reviewed` label in the signed index means a maintainer read the code at that exact plugin name, version, and commit. An author entry file can never set the label. Maintainers keep review records beside a reviewers list; both folders are intended to sit behind CODEOWNERS and required code-owner review on the registry repository (branch rules are an owner action).

Record file `reviews/<name>.json`:

```json
{
  "format": 1,
  "name": "payment-x",
  "reviews": [
    {
      "version": "1.2.0",
      "commit": "0123456789abcdef0123456789abcdef01234567",
      "reviewer": "maintainer-one",
      "at": "2027-01-09T00:00:00.000Z"
    }
  ]
}
```

Maintainers list `reviewers.json`:

```json
{
  "format": 1,
  "reviewers": ["maintainer-one", "maintainer-two"]
}
```

Rules in plain words:

- A record counts only when the reviewer is on the maintainers list, the version and commit match the entry exactly, and `at` is not in the future
- A record never carries over to another version or another commit; moving a tag drops the label until a new record matches the new commit
- Removing a record removes the label on the next index build; the label is never copied forward from the previous index
- First listings, releases that add capabilities, network domains, payment origins, or dependencies (including a lowered or widened dependency range), and sensitive plugins cannot be listed without a matching record
- A release that adds nothing risky and is not sensitive may be listed without a record and then carries `reviewed: false`

Sensitive plugins (always need a record, including patch releases with no other change): types `payment`, `shipping`, `tax`, `order`, `orders`, `customer`, `customers`, `cart`, `checkout`, `invoice`, or `discount`; any non-empty `payment_origins` entry; or the capability `sessions:customer`. The sensitive set lives in one frozen constant in the review tools so the owner can extend it later.

Pass both `--reviews` and `--reviewers` to `index build`. Omitting both keeps the older default (every entry `reviewed: false`). Passing only one is a usage error. When review inputs are present, a blocked entry fails the build with `review_required` and no index file is written. Use `review check` on a pull request to see which entries need review before the build.

## Gate checks

The gate never runs a plugin's own scripts. It builds with the pinned bundler through the author CLI and runs `npm audit` read-only on the lockfile. Every failing check names itself and the reason in plain words.

| Check               | What it means                                                                                         | How to fix a failure                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `source-pin`        | The tag resolves to the pointer commit and the checkout HEAD matches                                  | Move the tag back to the pinned commit, or publish a new version with a new commit |
| `manifest`          | `plugin.json` matches the shared manifest schema                                                      | Fix the first schema error named in the report                                     |
| `build-twice`       | Two clean builds produce identical bytes                                                              | Remove non-determinism (timestamps, absolute paths) from the entry module          |
| `capabilities`      | Declared capabilities equal used capabilities; unused declared capabilities fail                      | Drop unused declarations or use the capability you declared                        |
| `imports`           | No forbidden imports or globals in the bundle                                                         | Remove the named import or global; import SDK types only                           |
| `license`           | SPDX id is on the allow-list and a `LICENSE`, `LICENSE.md`, or `COPYING` file exists                  | Use an allowed license and commit the license file                                 |
| `dependency-audit`  | `npm audit --omit=dev --audit-level=high` is clean; a lockfile is required when `package.json` exists | Commit the lockfile; fix or pin advisories at high or critical                     |
| `slot-suites`       | Claimed slots with a suite pass their contract suite                                                  | Fix the named `part/id` failures, or drop a slot claim you do not implement        |
| `file-policy`       | Bundle files stay inside the shared path, count, and size rules                                       | Remove disallowed names (such as `package.json`), symlinks, or oversized files     |
| `version-immutable` | A name and version already in the previous index keep the same bundle hash                            | Never move a tag or republish a version; publish a new version instead             |

## About the name

Stallforge is a placeholder product name until the owner confirms it is final.
