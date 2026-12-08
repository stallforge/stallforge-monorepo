---
title: Registry key ceremony
section: Guides
order: 56
---

# Registry Key Ceremony

This guide walks you through creating the offline root key, certifying a CI signing key, and keeping private material out of git. Use `@stallforge/registry-tools` (`stallforge-registry`) on an offline or carefully controlled machine. The project ships no key. Never commit a private key. The tool refuses to write a private key inside a git work tree.

For root-list rotation steps after you have a public key to commit, see [Plugin registry](registry.md#key-rotation). This page does not copy those steps.

## 1. Generate the offline root pair

On an offline machine, write the root pair to an empty folder that is not inside any git work tree:

```bash
stallforge-registry keys generate --out /secure/offline/root --id root-a
```

Store `root-a.private.pem` only on offline media. Keep the mode `0600` file as written. The command prints the public key and fingerprint; it never prints the private key.

## 2. Commit only the root public key

Commit the public half into the runtime root key list through a normal pull request. Follow the overlap and drop steps in [Plugin registry](registry.md#key-rotation). Do not put the private file in the repository, in CI secrets, or in a backup that is not offline.

## 3. Generate and certify the CI signing key

Generate a separate signing pair (also outside any git tree):

```bash
stallforge-registry keys generate --out /secure/offline/signing --id ci-2027-01
```

Certify it with the offline root private key (default lifetime is 90 days; the tool allows at most 100):

```bash
stallforge-registry keys certify \
  --root-key /secure/offline/root/root-a.private.pem \
  --root-id root-a \
  --signing-public /secure/offline/signing/ci-2027-01.public.txt \
  --key-id ci-2027-01 \
  --days 90 \
  --out /secure/offline/cert
```

Store the signing private key only as a secret of a protected environment (required reviewers) in the registry repository. Commit `signing-key.json` and `signing-key.json.sig` into the registry repository. Never store the root private key in that environment.

## 4. Build and sign the index

When the registry repository is ready, build canonical index bytes from entry files and optional maintainer review records, then sign the exact on-disk bytes:

```bash
stallforge-registry index build \
  --entries ./entries \
  --reviews ./reviews \
  --previous ./index.json \
  --out ./out \
  --signing-key-id ci-2027-01 \
  --lifetime-days 14

stallforge-registry index sign \
  --index ./out/index.json \
  --signing-key "$SIGNING_PRIVATE_PEM_PATH" \
  --cert ./signing-key.json \
  --cert-sig ./signing-key.json.sig \
  --root-keys ./root-keys.json
```

`index sign` verifies the full chain before it exits 0. Confirm with:

```bash
stallforge-registry index verify --dir ./out --root-keys ./root-keys.json
```

## 5. Rotate the signing key about every 90 days

Repeat step 3 with a new signing key id, store the new private key in the protected environment, and publish the new certificate files. Then build and sign a fresh index that names the new `signing_key_id`.

## 6. If the signing key leaks

Stop using that key. Publish a new certificate for a replacement signing key and an index whose `signing_key_id` matches the new certificate. Revoke affected plugin versions in that index when needed. Emergency root rotation lives in [Plugin registry](registry.md#emergency-rotation); do not keep a compromised root key in the shipped list.
