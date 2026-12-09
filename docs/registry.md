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

## Installing Plugins

The admin Plugins area has three tabs. The Directory tab lists what the registries you trust offer. The Installed tab lists what runs on your instance, with its version, trust label and state. The Registries tab shows each registry, its key fingerprint and the state of its last refresh.

Before you install, the review page shows what the plugin asks for: its capabilities, the network domains it may reach, the payment origins it declares, the plugins it depends on, and whether the registry marked it reviewed. You confirm exactly that list. A confirmation that leaves out a capability is refused.

The runtime checks in a fixed order and refuses at the first failure:

1. It reads only an index that passed the two-level signature check.
2. It downloads each file by its content hash from the registry address and compares every hash.
3. It compares the bundle's manifest with the signed index entry.
4. It stages the verified files in a private folder, then moves them into the plugin folder, updates the plugin list and activates the plugin.

The runtime writes nothing to the plugin folder or the plugin list before the hashes match, and it never runs a package manager or an install script. A refused install leaves the folder, the list and the install records as they were.

Plugins the registry did not review stay off until you turn on the instance setting for unreviewed plugins. They also need a recent Node version and run in a separate process. To install offline, upload a bundle on the review page; an uploaded bundle always counts as unreviewed.

An update keeps the old code in memory until the process restarts, and the admin tells you when a restart is advisable. Detaching a plugin switches it off and keeps its data. Deleting the data is a separate step: you type the plugin name, and the runtime records an audit entry. When the registry revokes a version as critical, the runtime switches that version off on its next refresh without any admin action and shows a notice.

The runtime package docs describe the routes and refusal codes in detail: `packages/runtime/docs/registry-install.md`, `registry-manage.md`, `registry-upload.md` and `registry-revocation.md`.

### What the install test proves

One end-to-end test walks the whole flow against a signed fixture registry in seven steps: index fetched, index verified, bundle fetched, bundle verified, capabilities reviewed, installed, activated. It then runs a matrix of refusals, three or more of which change a single byte, and checks that each leaves the plugin folder, the plugin list and the install records untouched. Two facts are measured, not assumed: the runtime writes nothing before the hashes match, and the install starts no child process.

## Maintainer guides

- [Registry key ceremony](registry-keys.md) — generate the offline root pair, certify the CI signing key, and keep private keys out of git.
- [Publish a plugin to the registry](registry-publishing.md) — contributor pointer files, maintainer review, and the owner setup checklist for the registry repository.
- [Publish a plugin to the registry](registry-publishing.md) — contributor pointer files, maintainer review, and the owner setup checklist for the registry repository.

