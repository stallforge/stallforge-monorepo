# Offline plugin upload

An operator can install a plugin without a registry by uploading one packed bundle file through the admin API or the command line. The runtime verifies the same checks as a registry install (file policy, hashes, manifest and registry entry agreement, SDK range, safety scan, and capability confirmation) except the signed index. Because there is no signed index, every uploaded bundle installs as unreviewed.

Nothing in this path downloads anything. A body that includes a URL is refused.

## File format

A `.plugin-bundle` file is one gzip stream. After gunzip the bytes are:

1. The ASCII marker line `PLUGIN-BUNDLE 1`
2. One JSON header line `{ "files": [{ "path", "sha256", "bytes" }] }`
3. The raw file bytes in header order

Paths follow the shared registry file rules. Compression bombs, path tricks, duplicate paths, trailing bytes, and hash or length mismatches are refused before any file is written.

## Pack a bundle

From a folder written by `publish`:

```bash
# from the CLI package: pack the folder publish wrote
pack dist/NAME-VERSION [--out FILE] [--force]
```

The CLI verifies the folder, writes one `.plugin-bundle` file, and prints the path, size, and SHA-256 of that file.

## Install through the admin

1. `POST /api/registry/upload/check` with `{ "file_base64": "..." }` returns the review model (`source.kind` is `upload`, `reviewed` is false, `confirm_required.unreviewed` is true). It installs nothing.
2. `POST /api/registry/upload/install` with the same file and `{ "confirm": { "capabilities", "network_domains", "unreviewed": true } }` places the plugin, records the install, approves the confirmed capabilities, and activates it.

Both routes need `plugin:install`. The install route is gate-exempt for maintenance mode; the unreviewed instance setting and `confirm.unreviewed` still apply.

## Install on the command line

With the server stopped:

```bash
plugin install-bundle path/to/NAME-VERSION.plugin-bundle
```

The command unpacks and verifies the file, places `plugins/NAME-VERSION`, adds a list entry with `enabled: false` and `trust: unreviewed`, and records a `plugin_installs` row with `source_kind: upload`. It prints the next `plugin approve` command and reminds the operator to enable the plugin.

## Why uploaded bundles are always unreviewed

The hashes inside the bundle prove only that the files are consistent with each other. They do not prove who made the bundle. Unreviewed installs need:

- the instance setting for unreviewed plugins turned on
- a Node version the unreviewed gate accepts
- explicit `confirm.unreviewed: true` on the admin install (the CLI path places a disabled entry and leaves approval to `plugin approve`)

## Refusal reasons

HTTP status is `conflict` (409) unless noted. The reason name is in `details.reason`.

| Reason                                                                                                      | Meaning                                                                             |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `bad_upload` (400)                                                                                          | Empty, non-base64, oversized, or a URL field                                        |
| `not_gzip`                                                                                                  | The bytes are not a gzip plugin bundle                                              |
| `too_large`                                                                                                 | Inflated size or listed total exceeds the limit                                     |
| `bad_format` / `bad_header`                                                                                 | Missing marker or invalid header                                                    |
| `file_not_allowed` / `duplicate_path` / `file_missing` / `file_extra` / `hash_mismatch` / `length_mismatch` | Container integrity failures                                                        |
| `entry_mismatch`                                                                                            | Manifest or registry entry does not agree with the files, or the safety scan failed |
| `incompatible_sdk`                                                                                          | The plugin SDK range does not match the running SDK                                 |
| `official_name`                                                                                             | An official plugin name cannot be replaced                                          |
| `already_installed`                                                                                         | That name is already installed                                                      |
| `dependency_missing` / `dependency_range`                                                                   | A declared dependency is not installed (uploads never auto-install from a registry) |
| `unreviewed_setting_off`                                                                                    | Unreviewed plugins are off on this instance                                         |
| `unreviewed_node_too_old`                                                                                   | The Node version is below the minimum for unreviewed plugins                        |
| `unreviewed_confirmation_missing` (400)                                                                     | Admin install without `confirm.unreviewed: true`                                    |
| `bad_confirmation` (400)                                                                                    | Capability or domain lists do not match the plugin                                  |

Every refusal leaves the plugins folder, the plugin list, and `plugin_installs` unchanged, and writes an audit entry with outcome `denied` and the reason (no file bytes in the details).
