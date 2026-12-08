# `@stallforge/registry-tools`

Maintainer CLI for the signed plugin registry: generate Ed25519 keys, certify a short-lived CI signing key, build a canonical index from entry files, and sign or verify the published chain. Plugin authors do not need this package; use the author CLI to build a registry entry for a plugin.

Binary: `stallforge-registry`.

## Commands

- `keys generate --out <dir> --id <name>` — write a private PEM (`0600`) and a public key file; refuses a git work tree and a non-empty folder; never prints the private key
- `keys certify --root-key <pem> --root-id <id> --signing-public <file> --key-id <id> --days <n> --out <dir>` — write `signing-key.json` and `signing-key.json.sig`
- `index build --entries <dir> --out <dir> --signing-key-id <id> [--reviews <dir>] [--previous <index.json>] [--lifetime-days 14]` — write canonical `index.json` bytes
- `index sign --index <file> --signing-key <pem> --cert <signing-key.json> --cert-sig <file> --root-keys <root-keys.json>` — write `index.json.sig` and verify the chain before success
- `index verify --dir <dir> --root-keys <file> [--last-version n]` — run the shared chain verifier on a directory

Depends only on workspace packages (`@stallforge/contracts`, `@stallforge/cli`, `@stallforge/plugin-sdk`). No third-party runtime dependency. No command reads `process.env` for a key or a path.

See `docs/registry-keys.md` for the key ceremony and `docs/registry.md` for the trust model.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final.
