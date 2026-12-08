# Admin settings forms

Every plugin that declares settings gets a generated settings form. The server compiles the schema, validates every value, and never asks the browser to evaluate a schema.

## Group list

`GET /api/admin/settings-form` (permission `setting:read`) returns one group for Platform (`owner: "core"`) when any core setting opts into the form, plus one group per active plugin with `source` of `schema` or `declared`. Groups whose schema failed to compile are still listed with an `error` string. Each group also carries:

- `attention` — true when a required setting is empty or invalid
- `changed_at` — last change time across the group's keys, or null

## Schema sources

| Source     | When                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------ |
| `schema`   | The manifest names `settings_schema` (and optional `ui_schema`) files in the plugin folder |
| `declared` | The manifest only has a `settings` list; the server synthesizes a schema                   |
| `core`     | Platform settings that set `form: true` on the declaration                                 |
| `none`     | No settings — the owner is omitted from the list                                           |

Unsafe schemas are refused with a clear message naming the plugin and the reason. Other groups still load.

## Shared visibility predicate

Conditional fields use `visibleWhen` in the UI schema. The five operators are `equals`, `in`, `notEmpty`, `all`, and `any`. One interpreter exported as `evaluatePredicate` from the contracts admin predicate module is used by the server (to skip requirement checks on hidden fields) and by the admin (to hide them). Shared vectors live next to that module.

## Hidden-field rule

Hidden fields keep their stored values; the admin does not need to send them. On validate and save, a `required` error for a field whose `visibleWhen` is false under the merged values is dropped. Values for hidden fields are still type-checked when present.

## Secrets

Secret fields never appear in `values`. Answers carry only `{ "<key>": { "set": true|false } }`. On save:

- a string replaces the stored secret
- `null` clears it
- an omitted key leaves it unchanged

Audit rows list changed key names only — never values or secret text.

## Version and conflict

Each read returns a `version` string (`v1:` plus a short digest of per-key versions). `PUT` requires `expected_version`. A stale version answers **409** `conflict` with:

```json
{
  "code": "conflict",
  "details": {
    "current_version": "v1:…",
    "values": {}
  }
}
```

Nothing is written on conflict. Unchanged plain values are not rewritten.

## Dry-run

`POST /api/admin/settings-form/:owner/validate` (permission `setting:write`, because it may carry secrets) merges incoming values over stored ones and returns `{ valid, errors }` without writing. The request body is capped at 256 KiB.

Error entries look like:

```json
{ "path": "/timeout_ms", "code": "maximum", "params": { "limit": 60000 }, "message": "Must be at most 60000." }
```

## Plugin actions

Manifest `actions` with `scope: "settings"` appear on the form when the caller holds the action permission. `needs_saved_values` is true unless the action sets `uses_unsaved_values: true`.

## Limits

| Limit                | Value           |
| -------------------- | --------------- |
| Settings schema file | 64 KiB          |
| Request body         | 256 KiB         |
| Values object keys   | 500             |
| Validation wall time | 200 ms          |
| Secret string        | 4096 characters |
| Returned errors      | 100             |

Routes live under `/api/admin/settings-form/...` so they do not collide with `/api/settings/:owner/:key`.
