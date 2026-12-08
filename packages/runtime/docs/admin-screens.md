# Admin screens

Editable screens are JSON component trees. Staff save a draft, publish immutable versions, and restore an older version into the draft. The server validates every save and every publish against the allow-listed component registry in the contracts package. Raw HTML, CSS, script, event handlers and unsafe URLs are refused.

Trees render in the admin in this release. The storefront does not render them yet.

## Routes

| Method | Path                                    | Permission                          | Notes                                                           |
| ------ | --------------------------------------- | ----------------------------------- | --------------------------------------------------------------- |
| GET    | `/api/screens`                          | `screen:read`                       | List screens for the store                                      |
| POST   | `/api/screens`                          | `screen:write`                      | Create a screen from a tree or `copy_from`                      |
| GET    | `/api/screens/:key`                     | `screen:read`                       | Draft, revision and latest published tree                       |
| PUT    | `/api/screens/:key/draft`               | `screen:write`                      | Save draft text with optimistic `expected_revision`             |
| POST   | `/api/screens/validate`                 | `screen:write`                      | Validate text without writing; returns problems and an outline  |
| POST   | `/api/screens/:key/publish`             | `screen:write`                      | Publish the draft; requests a cache purge                       |
| GET    | `/api/screens/:key/versions`            | `screen:read`                       | Published version history                                       |
| POST   | `/api/screens/:key/restore`             | `screen:write`                      | Copy a version into the draft only                              |
| GET    | `/api/screens/:key/published`           | `screen:read`                       | Latest published tree (`stale: true` if it no longer validates) |
| DELETE | `/api/screens/:key`                     | `screen:write`                      | Delete a screen and its versions                                |
| GET    | `/api/admin/plugin-screens/:plugin/:id` | authenticated + declared permission | Read-only plugin-shipped tree                                   |

Mutating routes require an idempotency key. Scope defaults to the default tenant and store; pass `tenant_id` and `store_id` when working on another store.

## Draft and publish model

- One draft per screen. Saves bump `draft_revision`. A stale `expected_revision` answers 409 with `details.server_draft_text` so the editor can show a line diff.
- An invalid draft is refused (400 with a problems list). The stored draft is always valid.
- Publish copies the draft into an immutable `screen_versions` row, bumps `published_version`, and audits `screen.published`. Publishing an unchanged draft answers 412.
- Restore replaces the draft only. It never changes `published_version`. The next publish records `restored_from`.
- Limits: 200 screens per store; 100 published versions per screen (older versions are pruned, never the current one).

## Registry rules

Validation uses `checkScreenTree` from the contracts package. The runtime adds a JSON line index, locale gap listing, and a byte-limit check. There is no second copy of the component registry in the runtime.

Refused:

- unknown or core-owned components (`LoginForm`, `PasswordChange`, `MfaEnrollment`, `SecretField`)
- string values that contain `<`
- `style`, `script` and `on*` keys
- `javascript:`, `data:`, `http:` and protocol-relative URLs

Accepted URL forms: `https://…` and admin route ids with a `route:` prefix.

Locale text may be a plain string or a map from locale code to string. The validate route can list missing locales when a map lacks the requested locale and the `en` fallback.

Size limits (from contracts): 262144 bytes, depth 12, 2000 nodes, 2000 characters per string. Problems are capped at 50 and sorted by line.

## Cache purge on publish

Every successful publish appends one outbox event named `cache.purge_requested` with tags `screens` and `screen:<key>`. CDN plugins act on that event the same way they act on other purge announcements.

## Plugin-shipped screens

A plugin may declare `screens[]` in its manifest:

```json
{
  "id": "overview",
  "attach_to": "home.widgets",
  "file": "screens/overview.json",
  "permission": "order:read",
  "title_key": "screens.overview",
  "order": 10
}
```

The file path must stay inside the plugin folder. The runtime serves it read-only from `/api/admin/plugin-screens/:plugin/:id` to callers who hold the declared permission. An invalid file answers 422 (`manifest_invalid`) with the problem list for the plugin author. Navigation and other plugin surfaces stay up even when a screen file fails validation.

Operators customize a plugin screen by creating a new editable screen with `copy_from: "<plugin>/<id>"`. Plugin screens are not stored in the screens table until copied.
