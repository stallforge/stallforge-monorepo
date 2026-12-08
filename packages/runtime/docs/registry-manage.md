# Managing installed plugins

Operators upgrade, detach, attach and remove data for plugins that were installed from a registry. Every mutating action needs the `plugin:install` permission and writes an audit entry. Nothing upgrades on a timer or during housekeeping.

## Upgrade

An upgrade follows the same download, verify, confirm and activate path as an install, and only accepts a strictly greater version from a registry the operator picks (usually the one the plugin was installed from).

1. The operator opens the upgrade review for a plugin name. The answer includes the newest compatible version (or `upgrade: null`), whether old code will stay in memory, capability changes, trust changes and any blocking reason.
2. The operator confirms capabilities (and `confirm.unreviewed` when the target is unreviewed).
3. The runtime locks so only one install or upgrade runs at a time, downloads and verifies the bundle in memory, places it under `plugins/<name>-<version>`, and approves the confirmed capabilities.
4. In-process plugins deactivate the old version, point the plugin list at the new folder and activate inside one application swap. Unreviewed child-process plugins change the list entry and call the loader upgrade (spawn, ready, swap, kill) instead.
5. On success the install row records the new version plus `previous_version` and `previous_dir`. Only the last previous folder is kept. On failure the list entry is restored, the new folder is removed and the old version keeps answering.

There is no automatic upgrade. Refreshing a registry never changes an installed version.

### Old code in memory

In-process upgrades leave the previous module instance in memory until process restart. The admin reports restart advice from the loader status once the loaded-version threshold is crossed; see [hot activation](./hot-activation.md). Child-process upgrades replace the process in place and never raise that recommendation.

### Rollback

A failed upgrade restores the plugin list entry (dir and trust) exactly as it was, removes the new folder and records a `plugin.upgrade` audit entry with result `rolled_back`. The previous version keeps serving.

## Detach and attach

Detach switches a plugin off and removes its list entry. The code folder and its tables stay. The install row gets `detached_at`. Re-attach puts the stored folder back on the list, activates it and clears `detached_at`. Rows written before detach are readable again.

A plugin that another attached plugin depends on cannot be detached. The answer is `conflict` with reason `has_dependents` and the dependent names. Official image plugins cannot be detached through this path.

## Remove data

Removing data is a separate action. It works only on a detached plugin. The operator must type the plugin name exactly (`confirm_name`). The runtime then drops:

- every physical table named in that plugin's stored declaration (`p_<plugin>__<table>`)
- the `plugin_declarations` row
- `plugin_approvals` rows for the plugin
- settings rows owned by the plugin
- vault secrets owned by the plugin
- schema migration history for that plugin's namespace (so a later attach recreates tables)

Code folders and the `plugin_installs` row stay (still marked detached). A later attach activates the plugin with empty tables and a fresh declaration. Names come from the declaration and pass identifier checks; the drop list never uses a SQL `LIKE` pattern, so a plugin named `pay` never touches `pay-extra`.

## Installed list

`GET /api/registry/installed` (permission `system:read`) returns each installed plugin with version, source, trust, state, detach mark, revoke info, dependents, an optional upgrade hint and `runs_as` (`process` or `child`). The same answer includes `restart.recommended`, `reasons`, and `old_versions` (in-process loads beyond boot; child loads never count) from the loader.

## Audit entries

| Action      | Audit action                                     |
| ----------- | ------------------------------------------------ |
| Install     | `plugin.install`                                 |
| Upgrade     | `plugin.upgrade`                                 |
| Detach      | `plugin.detach`                                  |
| Attach      | `plugin.attach`                                  |
| Remove data | `plugin.remove_data` (counts only, never values) |

Revocation and SDK compatibility sweeps, notices and the `GET /api/registry/notices` route are covered in [registry-revocation.md](./registry-revocation.md).
