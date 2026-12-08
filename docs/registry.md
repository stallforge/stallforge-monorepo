---
title: Plugin registry
section: Guides
order: 55
---

# Plugin Registry

## What the registry is

The plugin registry is a signed static directory of reviewed plugins. It lists plugin metadata, content hashes and a reviewed label so the runtime can decide what to trust. It is not a package host that runs plugin code, not an npm registry, and not a place where authors publish arbitrary download URLs.

## Files it serves

A registry publishes:

- `index.json` and `index.json.sig` — the signed directory and its detached signature
- `signing-key.json` and `signing-key.json.sig` — the short-lived signing certificate and its signature
- `blobs/<sha256>` — content-addressed bundle and manifest bytes

Index entries carry hashes and sizes only. They never include a download address. Clients build blob URLs from the registry base address and the hash.

## Trust chain

Verification is a two-level Ed25519 chain over the exact published bytes:

1. The runtime embeds a root public key list.
2. A root key signs the certificate.
3. The certificate key signs the index.

The verifier never re-serializes JSON. An unsigned index, a bad signature, an expired certificate or index, an older version than the highest already seen, or a key the root list does not vouch for is refused with a distinct machine reason. An empty root list refuses the official registry with `no_root_key`.

## How operators set registries

Operators see and configure registries through the runtime and admin (those screens land in later work). The default registry address is one constant built from the product brand slug. You can add a mirror or a private registry; each still needs a root public key you trust and embed the same way.

## Key rotation

Maintainers rotate root keys with a short overlap:

1. Add the next root public key to the shipped list (keep the current key) and release a runtime image so instances learn the next key.
2. After one release cycle, start signing new certificates with the next root key.
3. One release later, drop the old root key from the list and ship again.
4. Emergency rotation means a new release that removes the compromised key (and adds a replacement if needed), plus entries on the index revocation list for affected plugins.

## Emergency rotation

If a signing key or root key is compromised, stop publishing with it, ship a runtime image that removes the bad root key, and revoke affected plugin versions in the next signed index. Do not leave a compromised key in the overlap window.

## Checking the root key

Run the doctor command to show the embedded root key fingerprints and whether the official registry would verify with the current list. Until maintainers publish a root public key, doctor reports that the official index is refused.

## No default key

The project ships no default, fallback or test root key. The official index is refused until the maintainers commit a real public key to the runtime image.

## Maintainer guides

- [Registry key ceremony](registry-keys.md) — generate the offline root pair, certify the CI signing key, and keep private keys out of git.
- [Publish a plugin to the registry](registry-publishing.md) — contributor pointer files, maintainer review, and the owner setup checklist for the registry repository.
- [Publish a plugin to the registry](registry-publishing.md) — contributor pointer files, maintainer review, and the owner setup checklist for the registry repository.

