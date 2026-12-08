---
title: Admin Extensions
section: Plugins
order: 90
---

# Admin Extensions

You declare admin UI in the plugin manifest. The admin never imports your code for settings forms or screen trees; it renders from the contracts package rules. Custom modules load only when you declare them and the operator can see them.

## Three tiers

1. **Settings form.** Point `settings_schema` at a JSON Schema file. Optionally add `ui_schema` for widgets and `visibleWhen` predicates. The server validates every value.
2. **Screen tree.** List entries under `screens` that point at JSON files built from the allow-listed component registry.
3. **Custom module.** List entries under `admin` that point at ESM modules. The shell mounts the module under the page header it draws from the manifest.

## Attachment points

Every `screens` and `admin` entry sets `attach_to` to an id from `extension-points.json`:

| Id | Accepts |
| --- | --- |
| `nav.sell` | screen, module |
| `nav.configure` | screen, module |
| `home.widgets` | screen, module |
| `setup.checklist` | screen |
| `plugin.pages` | screen, module |
| `page.actions` | screen |
| `row.actions` | screen |
| `bulk.actions` | screen |
| `settings.sections` | screen |

An unknown id, or a kind the point does not accept, is refused when the manifest is validated.

## Manifest fields

### Screens

```json
{
  "screens": [
    {
      "id": "orders-board",
      "attach_to": "nav.sell",
      "file": "screens/orders.json",
      "permission": "orders:read",
      "title_key": "orders.board",
      "icon": "orders",
      "order": 100
    }
  ]
}
```

`permission` is required. Optional fields: `title_key`, `icon`, `order`, `feature`, `target`.

### Admin modules

```json
{
  "admin": [
    {
      "id": "fulfillment-board",
      "module": "admin/board.mjs",
      "attach_to": "nav.sell",
      "permission": "orders:read",
      "title_key": "fulfillment.board",
      "kit": "^1.0.0"
    }
  ]
}
```

Items are objects (not path strings). Required: `id`, `module`, `attach_to`, `permission`, `title_key`.

### Settings schema and UI schema

```json
{
  "settings": [{ "key": "api_url", "type": "string" }],
  "settings_schema": "settings.schema.json",
  "ui_schema": "ui.schema.json"
}
```

`ui_schema` requires `settings_schema`. The settings schema file must stay inside the plugin folder, stay under 64 KiB, and map every property to a declared `settings[].key` with a matching JSON type.

### Json setting type

Use `"type": "json"` when a list or object widget needs a stored value. The optional `default` may be any JSON value up to 8192 bytes.

### Payment origins

```json
{
  "payment_origins": {
    "script": ["https://js.example.test"],
    "frame": ["https://checkout.example.test"],
    "connect": ["https://api.example.test"]
  }
}
```

Each list holds at most 10 unique https origins (host and optional port only). Paths, plain http, and credentials are refused.

## Screen tree rules

A tree is a JSON object with exactly one `Page` at the root. The contracts package `checkScreenTree` refuses:

- Unknown component names and core-owned names (`LoginForm`, `PasswordChange`, `MfaEnrollment`, `SecretField`) with `{name} is not an available component.`
- Any string prop that contains `<`
- Props that are not listed for that component
- URLs that are not `https:` or an admin route id (`route:` prefix)
- An `Image` without `alt` unless `decorative` is true
- A `Heading` that skips a level
- Duplicate `Tabs` ids
- Bindings that are not `{ "bind": "a.b.c" }`
- Trees over 262144 bytes, deeper than 12 levels, or with more than 2000 nodes

String props may be a plain string or a locale map (`{ "en": "Orders" }`). Map keys must be locale codes; map values must not contain `<`.

## Translations files

The `translations` map points each locale at a JSON file. Each file is a flat object of key to plain string. Keys match `^[a-z][a-z0-9_.]{0,80}$`. Plural forms use `key_one` and `key_other`. Values are at most 500 characters and must not contain `<`.

## Permission rule

Every `screens` and `admin` entry declares the permission needed to see it. The shell drops contributions the signed-in actor cannot use.

## Design tokens

Admin and starter styling come from `@stallforge/design-tokens`. Plugin modules import the shared kit through the import map specifier `admin-kit` and use CSS variables; they ship no CSS, fonts or icons of their own.

```js
import { Button, Stack } from 'admin-kit';
```

Layout primitives `Stack`, `Inline`, `Grid` and `Box` accept token props `gap`, `padding`, `paddingInline` and `paddingBlock` with values `1` through `8`. Light and dark are chosen by the admin surface, never by the module.

Token names a plugin may use:

`--ds-bg`, `--ds-bg-panel`, `--ds-bg-hover`, `--ds-bg-raised`, `--ds-text`, `--ds-text-muted`, `--ds-text-subtle`, `--ds-border`, `--ds-border-control`, `--ds-accent`, `--ds-accent-hover`, `--ds-accent-pressed`, `--ds-on-accent`, `--ds-accent-text`, `--ds-accent-tint`, `--ds-focus`, `--ds-success`, `--ds-success-bg`, `--ds-success-border`, `--ds-warning`, `--ds-warning-bg`, `--ds-warning-border`, `--ds-danger`, `--ds-danger-bg`, `--ds-danger-border`, `--ds-danger-fill`, `--ds-danger-fill-hover`, `--ds-on-danger`, `--ds-scrim`, `--ds-space-1`, `--ds-space-2`, `--ds-space-3`, `--ds-space-4`, `--ds-space-5`, `--ds-space-6`, `--ds-space-7`, `--ds-space-8`, `--ds-size-target-min`, `--ds-size-control`, `--ds-size-row`, `--ds-size-target-touch`, `--ds-size-topbar`, `--ds-size-sidebar`, `--ds-size-rail`, `--ds-size-form-max`, `--ds-size-wrap`, `--ds-radius-1`, `--ds-radius-2`, `--ds-radius-3`, `--ds-radius-pill`, `--ds-shadow-1`, `--ds-shadow-2`, `--ds-duration-1`, `--ds-duration-2`, `--ds-duration-3`, `--ds-ease`, `--ds-font-sans`, `--ds-font-mono`, `--ds-font-display`, `--ds-text-meta`, `--ds-text-body`, `--ds-text-label`, `--ds-text-heading`, `--ds-text-display`.
