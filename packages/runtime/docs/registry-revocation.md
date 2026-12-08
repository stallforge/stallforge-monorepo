# Registry revocation and SDK compatibility

After install, two background sweeps keep installed plugins honest: the revocation sweep and the SDK compatibility sweep. Both write audit entries and open notices the admin banner and plugins page can read.

## What a revocation is

A registry index may list a plugin name and version under `revoked`. Only that registry's last verified index can revoke plugins that were installed from it. An operator-added registry never affects plugins that came from another registry. Uploaded plugins have no registry id and are never revoked.

## Severities

| Severity               | Effect                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Warning (non-critical) | The install row is marked revoked, one warning notice opens, and one `plugin.revoked` audit entry is written. The plugin keeps running.                            |
| Critical               | Same as warning, then the runtime switches the plugin off (and its attached dependents first). Each disable writes `plugin.revoked_disable` and a critical notice. |

## Who may revoke what

Revocations are read only from `indexFor` of the registry id stored on the install row. A foreign registry listing the same name and version does nothing to that install.

## Critical cascade

A disabled dependency would block switching off the revoked plugin, so the sweep deactivates attached dependents first (leaves first), then the revoked plugin. Each dependent gets its own audit entry with reason `dependency_revoked` and its own notice. Plugins that do not depend on the revoked one are untouched.

## When the registry is down

A refused or unreachable refresh keeps the last verified index bytes. The revocation sweep still applies that list (`allowStale`). A refused or expired registry also opens a `registry_stale` notice so the operator can see the refresh is not healthy. A later successful refresh closes that notice. A refused or tampered index never clears a revocation that the last good index already recorded.

## Un-revoke and re-enable

When a later verified index drops the revocation entry, the open revoked notice closes. The install row keeps `revoked_at` and the plugin stays disabled until an operator enables it. An informational notice says the registry no longer lists the revocation.

The generic activate route can turn a revoked plugin back on. The next sweep switches a still-critical revocation off again and records another `plugin.revoked_disable` audit entry.

## SDK compatibility sweep

The loader already refuses boot-time plugins whose manifest `sdk` range the running SDK does not satisfy (`reason` `sdk_range`). The compatibility sweep reads those loader views, opens one warning notice (critical for official image plugins) with code `sdk_range_not_supported`, and writes one `plugin.sdk_incompatible` audit entry per plugin, version and running SDK version. It never imports plugin code and never changes the plugin list. A second run adds nothing. The notice closes when the plugin becomes active (upgrade) or leaves the list (detach). Plugins refused for other reasons produce no compatibility notice.

What the operator does: upgrade to a compatible version, or detach the plugin.

## Notices route

`GET /api/registry/notices` (permission `system:read`) returns open notices newest first, at most 200:

```json
{
  "notices": [
    {
      "id": "...",
      "kind": "revoked",
      "severity": "critical",
      "plugin": "widget-x",
      "version": "1.0.0",
      "code": "revoked_critical",
      "message": "...",
      "created_at": "..."
    }
  ]
}
```

Kinds include `revoked`, `sdk_incompatible` and `registry_stale`. Sweeps are idempotent: a unique key on notices and a created flag gate every audit write.

## Related

- [registry-install.md](./registry-install.md) covers install from a signed index.
- [registry-manage.md](./registry-manage.md) covers upgrade, detach and the installed list.
