# Installing plugins from a registry

An operator installs a plugin from a registry the instance already has. The runtime checks compatibility, shows what the plugin asks for, downloads only content-addressed files from that registry, verifies every hash, writes the bundle into the plugins folder, activates it by swapping the application, and answers with where to configure it.

## Install steps

1. Build an install plan from the verified index: SDK range, revoked list, dependency order, and the confirm lists.
2. Refuse early when the name is official, already installed, revoked, incompatible, or when an unreviewed plugin is not allowed.
3. Check the file list against the path policy before any download.
4. Download each file from `blobs/<sha256>`, check length and SHA-256 in memory, and keep the bytes in memory.
5. Write the verified files into a temporary `.incoming-*` folder on the same filesystem as the plugins folder.
6. Re-verify the folder with the loader checks (manifest, bundle, scan, SDK range) and compare it to the signed index entry.
7. Rename the folder to `plugins/<name>-<version>`, add the list entry, record the install row, approve the confirmed capabilities, and activate by application swap.
8. On any failure after a step has been placed, undo in reverse order: deactivate, remove the list entry, remove the record, remove the folder.

## What is verified

| Check                                                                                             | When                                           |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| File path policy                                                                                  | Before the first download                      |
| Blob length and SHA-256                                                                           | While downloading, in memory                   |
| Manifest, bundle hash, safety scan, SDK range                                                     | On the staged folder before rename             |
| Index entry fields vs manifest (name, version, type, sdk, capabilities, domains, payment origins) | On the staged folder before rename             |
| Author signature (when present)                                                                   | Before placement                               |
| Confirmed capabilities and domains                                                                | Through the approval service before activation |

Nothing is written into the plugins folder or the plugin list before every downloaded byte has been verified against the signed index.

## Refusal reasons

HTTP status is `conflict` (409) unless noted. The reason name is in `details.reason`.

| Reason                                  | Meaning                                                           |
| --------------------------------------- | ----------------------------------------------------------------- |
| `incompatible_sdk`                      | The plugin SDK range does not match the running SDK               |
| `official_name`                         | An official plugin name cannot be replaced by an install          |
| `already_installed`                     | That name is already in the instance                              |
| `bad_confirmation` (400)                | The confirm lists do not match what the plan requires             |
| `unreviewed_setting_off`                | Unreviewed plugins are off on this instance                       |
| `unreviewed_node_too_old`               | The Node version is below the minimum for unreviewed plugins      |
| `unreviewed_confirmation_missing` (400) | An unreviewed install needs `confirm.unreviewed: true`            |
| `bundle_hash_mismatch`                  | Downloaded bytes do not match the signed hash or length           |
| `file_not_allowed`                      | The index lists a path the policy refuses                         |
| `entry_mismatch`                        | The staged folder does not match the signed index entry           |
| `bad_author_signature`                  | An author signature is present but not valid                      |
| `dependency_missing`                    | No version in the registry satisfies a dependency                 |
| `dependency_range`                      | An installed dependency does not satisfy its range                |
| `dependency_cycle`                      | The dependency graph has a cycle                                  |
| `registry_unavailable`                  | The registry has no verified index or a blob could not be fetched |
| `revoked`                               | That version is on the revoked list                               |
| `install_busy`                          | Another install is already running                                |
| `activation_failed`                     | The plugin did not end active; the run was rolled back            |

## Rollback

One install run is one unit. When any step fails, every earlier step is undone. A rolled-back plugin leaves no folder and no list entry. Tables its activation created, if any, stay empty and are dropped by the remove-data action.

## Install scripts never run

The install path never starts a child process, never runs a package manager, and never executes an install script. Paths such as `package.json`, lockfiles, `node_modules`, dotfiles and non-allowed extensions are refused by the file policy.

## Dependencies

Missing dependencies are installed from the same registry in dependency order. Each dependency has its own confirmed capability and domain lists. A failure anywhere rolls the whole run back.

## Trust

List trust comes only from the signed index label (`reviewed` or `unreviewed`). A manifest or entry file cannot raise trust. Unreviewed installs need the instance setting, a supported Node version, and an explicit confirmation.

## Offline upload

Operators can also install from a packed bundle file without a registry. See [registry-upload.md](./registry-upload.md).

## After install

Upgrade, detach, attach, remove data and the installed list are covered in [registry-manage.md](./registry-manage.md).
