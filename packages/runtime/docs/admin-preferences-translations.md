# Admin preferences and translations

Signed-in staff choose a language; the runtime stores that choice per identity and serves plugin translation packs under each plugin's own key prefix.

## Preferences

- `GET /api/admin/preferences` returns the caller's preference row and the instance default locale.
- `PUT /api/admin/preferences` updates locale, theme, density and the keyboard-shortcuts switch. The body may set `locale` to `null` to clear the personal choice. Mutating calls require an idempotency key.

Shape:

```json
{
  "locale": null,
  "default_locale": "en",
  "theme": "system",
  "density": "comfortable",
  "shortcuts": true
}
```

When `locale` is null, the admin falls back to `default_locale`, then to English, per key.

## Instance default locale

Set `<PREFIX>_ADMIN_DEFAULT_LOCALE` (see [configuration.md](configuration.md)). The default is `en`. The preferences route reads it as `default_locale`.

## Locales and packs

- `GET /api/admin/locales` lists the instance default and every active plugin that declares `translations` in its manifest.
- `GET /api/admin/translations/:plugin/:locale` returns the pack for that plugin and locale. Any signed-in staff session may call it.

A plugin declares files in `plugin.json`:

```json
{
  "translations": {
    "en": "locales/en.json",
    "hi": "locales/hi.json"
  }
}
```

## Pack rules

The loader refuses a pack that breaks any of these rules:

- The file path must stay inside the plugin folder.
- The file is at most 200 KB and holds at most 2000 keys.
- The JSON value is a flat object of string values.
- Every key matches `^[a-z][a-z0-9_.-]{0,100}$` and starts with `<plugin-name>.`.
- Values must not contain `<`.
- The plugin name must not be a reserved core namespace (`nav`, `shell`, `generic`, `auth`, `connection`, `plugins`, `users`, `roles`, `settings`, `jobs`, `audit`, `health`, `branding`, `security`, `preferences`, `screens`, `home`, `common`).

## Resolution order

For each key the admin tries the user's pack, then the instance default pack, then English. A missing key never returns a blank; production shows the key and development shows `[[key]]`.

## Adding a language pack

1. Add a JSON file under the plugin folder (for example `locales/hi.json`).
2. List it under `translations` in `plugin.json`.
3. Use only keys that start with the plugin name.
4. Keep English complete; other locales may omit keys and fall back.

See also [admin-session-navigation.md](admin-session-navigation.md) for the authenticated admin surface and [configuration.md](configuration.md) for `ADMIN_DEFAULT_LOCALE`.
