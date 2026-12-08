# Registry index format and two-level signing

- Status: accepted
- Author: maintainers
- Date: 2026-12-08
- Affects: contracts registry modules, runtime root key list, docs registry guide

## Summary

The plugin registry publishes a signed index and a short-lived signing-key certificate. Verification is a pure two-level Ed25519 chain: an embedded root public key list vouches for the certificate, and the certificate key signs the exact published index bytes. Format `1` files carry version, lifetime, revocation, and a reviewed label; index entries hold content hashes only, never a download address. The shipped root list starts empty so the official index is refused until maintainers commit a real public key. No default or fallback key exists.

## Motivation

A static host (or a mirror) can serve any bytes. Without a trust chain, an attacker who controls the host or a cache can forge an index, roll back to hide a revocation, freeze an old version, or point installs at attacker-controlled files. Signing only a re-serialized JSON object fails when whitespace or key order differs from what was published. The signed bytes must be the published bytes: the verifier takes the exact `index.json` and `signing-key.json` octets and never re-serializes them.

Key compromise and rotation also need a clear shape. A single long-lived root key in CI is too powerful; a short-lived CI key without an offline root has no recovery path. The two-level scheme keeps the root offline and embeds only public keys in the runtime image. An empty root list refuses every official index until maintainers publish a key.

## Detailed design

### Published files

| File                   | Role                                                               |
| ---------------------- | ------------------------------------------------------------------ |
| `index.json`           | Signed plugin directory (format 1)                                 |
| `index.json.sig`       | Detached Ed25519 signature over the exact index bytes (base64)     |
| `signing-key.json`     | Certificate for the CI signing key (format 1)                      |
| `signing-key.json.sig` | Detached signature over the exact certificate bytes, by a root key |
| `blobs/<sha256>`       | Content-addressed bundle and manifest bytes                        |

Index entries carry hashes, sizes, metadata and a `reviewed` boolean. No field on an entry is a URL or download address. Clients build blob URLs from the registry base address and the hash.

### Certificate fields

`format` (const 1), `key_id`, `public_key` (raw 32-byte Ed25519, standard base64), `root_key_id`, `not_before`, `expires_at`. Certificate lifetime is at most 100 days (about 90 days planned). Index lifetime default is 14 days (the registry re-signs weekly).

### Root key list

`root-keys.json` in the runtime image:

```json
{ "format": 1, "keys": [{ "id": "…", "public_key": "…", "valid_from": "…", "valid_until": null }] }
```

At most three keys. Each key has `id`, `public_key`, `valid_from` and `valid_until` (`null` means open). This is a rotation window, not a fallback: an empty list refuses everything with reason `no_root_key`.

### Verification order

`verifyChain({ indexBytes, indexSig, certBytes, certSig, rootKeys, now, lastVersion })` runs in this order and returns `{ ok: true, index, cert, root_key_id }` or `{ ok: false, reason, detail? }`:

1. Empty or missing root list → `no_root_key`
2. Missing index or certificate bytes or signatures → `unsigned`
3. JSON that is not an object, or `format !== 1` → `bad_format`
4. Certificate `root_key_id` not in the list → `unknown_root_key`
5. Certificate issued outside the named root key's validity window → `root_key_not_valid`
6. Certificate signature fails under the root public key → `bad_root_signature`
7. Clock before `not_before` → `cert_not_yet_valid`; at or after `expires_at` → `cert_expired`
8. Index signature fails under the certificate public key → `bad_index_signature`
9. Index `signing_key_id` differs from certificate `key_id` → `key_mismatch`
10. Index past `expires_at` → `index_expired`; issued more than five minutes ahead → `index_not_yet_valid`
11. Index `version` strictly less than `lastVersion` → `index_older` (equal version is allowed so a re-fetch of the same index passes)

Reason list (frozen): `no_root_key`, `unsigned`, `bad_format`, `unknown_root_key`, `root_key_not_valid`, `bad_root_signature`, `cert_not_yet_valid`, `cert_expired`, `bad_index_signature`, `key_mismatch`, `index_expired`, `index_not_yet_valid`, `index_older`.

### Default registry address

One constant in the contracts brand folder, built from the brand slug: `https://<slug>.github.io/registry/`. No other source file names that host.

### Key rotation procedure

1. Add the next root public key to `root-keys.json` (keep the current key) and ship a runtime release so instances learn the next key.
2. After one release cycle, start signing new certificates with the next root key.
3. One release later, drop the old root key from the list and ship again.
4. Emergency rotation: ship a release that removes the compromised key (and adds a replacement if needed), and add affected plugins to the index revocation list.

### Interfaces

Pure modules under `packages/contracts/src/registry/` export `verifyChain`, `REASONS`, key helpers, `parseIndex`, `parseCertificate`, `canonicalIndexBytes` and `FILE_RULES`. The runtime exports `loadRootKeys` over the shipped JSON file.

## Breaking change

No. New files and modules only. Before 1.0 the surface is experimental unless listed as stable.

## Migration notes

Operators who want the official registry must run a runtime image whose `root-keys.json` includes a maintainer-published root public key. Until that key is committed, the official index is refused with `no_root_key`. Custom or mirror registries still need a root key the operator trusts and embeds the same way.

## Alternatives

- **Single root key in the image:** simpler, but rotation forces every instance to take the same release that both adds and removes the key; instances that skip the release cannot verify. Rejected in favour of a short overlap list (at most three keys).
- **Multi-signature threshold:** rejected for a one-maintainer project; adds complexity without operational gain.
- **The Update Framework (TUF):** rejected as a new runtime dependency and a larger threat model than this directory needs.

## Compatibility

Format `1` extends only by adding optional fields. Required fields and closed objects (`additionalProperties: false`) stay. A future format bump is a new const and a new verifier path.

## Discussion period

Pre-1.0. Owner accepted the recommended file set, root list shape with rotation overlap, 14-day index lifetime and 100-day certificate cap on 2026-12-08 (YOLO execution of the registry trust plan).
