# Registry client

The runtime talks to plugin registries as a signed static directory. This page covers what the client fetches, how verification and refusal work, how mirrors behave, and how an operator adds another registry. The client does not install plugins yet; later admin pages cover install and activation.

## What the client fetches

For each enabled registry the client downloads four files from the registry base address:

1. `index.json` — the plugin directory body
2. `index.json.sig` — detached signature over the index bytes
3. `signing-key.json` — the short-lived signing certificate
4. `signing-key.json.sig` — detached signature over the certificate, made by a root key

Plugin blobs are content-addressed. The index never carries a download address. The runtime builds every blob URL as `<registry base>blobs/<sha256>` after the hash matches `^[0-9a-f]{64}$`.

Fetches use https only, refuse credentials in the URL, connect only after the host resolves to a public address, refuse redirects, and apply size and time caps.

## Refusal reasons

| Reason                                  | Meaning                                                                |
| --------------------------------------- | ---------------------------------------------------------------------- |
| `no_root_key`                           | No root public key is embedded, so the official registry cannot verify |
| `unsigned`                              | One of the four files is missing                                       |
| `bad_format`                            | The index or certificate is not a supported format                     |
| `unknown_root_key`                      | The certificate names a root key id the runtime does not have          |
| `root_key_not_valid`                    | The root key was not valid at the certificate issue time               |
| `bad_root_signature`                    | The certificate signature does not match the root key                  |
| `cert_not_yet_valid` / `cert_expired`   | The certificate is outside its validity window                         |
| `bad_index_signature`                   | The index signature does not match the certificate public key          |
| `key_mismatch`                          | The index signing key id does not match the certificate                |
| `index_expired` / `index_not_yet_valid` | The index is outside its validity window                               |
| `index_older`                           | The index version is lower than the highest version already stored     |

A refused or unreachable refresh keeps the last good index. The directory only shows entries from registries whose stored state is `ok` and whose index has not passed `expires_at`.

## Mirrors

The official registry address ships as one brand constant. Operators change that address in admin (for example to a mirror). There is no environment variable for the registry address.

A mirror cannot lie about the official index: verification still uses the embedded root key list. A tampered or rolled-back index is refused with a machine reason.

## Adding another registry

An operator adds a registry by entering its https base address and its root public key. The runtime previews the index with that key and shows the key fingerprint, the index version, and the plugin count. The add succeeds only after the operator confirms the same fingerprint the runtime computed.

Fingerprint confirmation protects against pasting an attacker-controlled root key by mistake. Mutations need the install permission and write an audit entry that names the registry id, never the key or the index body.

## What this does not do yet

The client lists and refreshes registries and builds the directory with a compatibility verdict per version. It does not download or install plugin bundles. Install and activation are covered by later admin flows.
