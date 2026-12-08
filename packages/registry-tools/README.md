# `@stallforge/registry-tools`

Maintainer CLI for the signed plugin registry: generate Ed25519 keys, certify a short-lived CI signing key, build a canonical index from entry files, sign or verify the published chain, prepare bundles from source pointers, and run the automated listing gate. Plugin authors do not need this package; use the author CLI to develop a plugin.

Binary: `stallforge-registry`.

## Commands

- `keys generate --out <dir> --id <name>` — write a private PEM (`0600`) and a public key file; refuses a git work tree and a non-empty folder; never prints the private key
- `keys certify --root-key <pem> --root-id <id> --signing-public <file> --key-id <id> --days <n> --out <dir>` — write `signing-key.json` and `signing-key.json.sig`
- `index build --entries <dir> --out <dir> --signing-key-id <id> [--reviews <dir>] [--previous <index.json>] [--lifetime-days 14]` — write canonical `index.json` bytes
- `index sign --index <file> --signing-key <pem> --cert <signing-key.json> --cert-sig <file> --root-keys <root-keys.json>` — write `index.json.sig` and verify the chain before success
- `index verify --dir <dir> --root-keys <file> [--last-version n]` — run the shared chain verifier on a directory
- `entries prepare --pointer <file> --version <v> --work <dir> --out <dir> [--previous <index.json>]` — shallow-fetch the pinned commit, build the bundle twice, write the bundle folder and a `.entry.json`
- `entries prepare-all --entries <dir> --work <dir> --out <dir> [--previous <index.json>]` — prepare every version in every pointer file; exits non-zero if any version failed
- `gate run --pointer <file> --version <v> --work <dir> [--previous <index.json>] [--format text|json]` — prepare then run the ten gate checks; exits 0 only on pass
- `gate run-all --entries <dir> --work <dir> [--previous <index.json>] [--format text|json]` — run the gate for every pointer version; prints failures grouped by plugin and exits non-zero if any failed

Depends only on workspace packages (`@stallforge/contracts`, `@stallforge/cli`, `@stallforge/plugin-sdk`). No third-party runtime dependency. No command reads `process.env` for a key or a path. Process starting (`git`, `npm`) lives in one module and never uses a shell.

See `docs/registry-keys.md` for the key ceremony and `docs/registry.md` for the trust model.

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
