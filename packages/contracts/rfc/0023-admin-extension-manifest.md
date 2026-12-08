# Admin extension manifest fields and screen contracts

- Status: draft
- Author: maintainers
- Date: 2026-12-08
- Affects: manifest schema, extension-points list, settings and UI schema files, public surface hashes

## Summary

Extend the closed plugin manifest so plugins can declare typed admin contributions: JSON screen trees (`screens[]`), ESM admin modules (`admin[]` as objects), settings and UI schema file paths, a `json` setting type, and `payment_origins`. Every screen and admin entry names an attachment point from `extension-points.json` and carries a `permission`. A screen tree is validated later by a shared allow-listed component registry. Nothing else about the manifest changes for plugins that use none of these fields.

## Motivation

The admin builds navigation and plugin pages from manifests. The manifest is a closed schema (`additionalProperties: false`), so new contribution kinds need explicit fields. Attachment points and permissions must be validated before any plugin code runs, so an untrusted manifest cannot invent a nav slot or skip an access check. Settings forms need a JSON Schema file plus an optional UI schema, validated on the server only. Payment widgets need https origins with no path so the storefront content security policy can list them safely.

## Detailed design

### Attachment points

A new file `extension-points.json` lists every attachable id and which kind it accepts (`screen`, `module`, or both). The initial ids are:

| Id                  | Accepts        | Group     |
| ------------------- | -------------- | --------- |
| `nav.sell`          | screen, module | sell      |
| `nav.configure`     | screen, module | configure |
| `home.widgets`      | screen, module |           |
| `setup.checklist`   | screen         |           |
| `plugin.pages`      | screen, module |           |
| `page.actions`      | screen         |           |
| `row.actions`       | screen         |           |
| `bulk.actions`      | screen         |           |
| `settings.sections` | screen         |           |

Composition rules in `src/manifest/validate.mjs` refuse an `attach_to` that is not listed, and refuse a kind the point does not accept (for example a module on `row.actions`).

### `screens[]`

Each item requires `id`, `attach_to`, `file` and `permission`. Optional fields: `title_key`, `icon`, `order`, `feature`, `target`. The file is a JSON screen tree validated by the screen-tree schema and the component registry in a later change.

### `admin[]`

Items change from relative-path strings to objects with required `id`, `module`, `attach_to`, `permission` and `title_key`, plus optional `icon`, `order`, `feature` and `kit` (a kit semver range the module needs).

### Settings schema and UI schema

Optional top-level `settings_schema` and `ui_schema` are relative paths. `ui_schema` requires `settings_schema`. Folder check `checkSettingsSchemaFiles(manifest, pluginDir)` confirms the settings schema file exists inside the plugin folder, is JSON, is at most 64 KiB, and that every property key matches a declared `settings[].key` with a matching JSON type (`string`, `number` or `integer`, `boolean`, enum as string enum, `secret` as string with `format: secret`, `json` as any).

### `json` setting type

Add `json` to the settings type enum. Its `default` may be any JSON value whose UTF-8 size is at most 8192 bytes. List and object widgets store values under this type.

### `payment_origins`

Optional object with `script`, `frame` and `connect` arrays. Each array holds at most 10 unique https origins (host and optional port only; no path, no credentials, no plain http).

### Translations file format

The existing `translations` map already points each locale at a relative path. File contents are a flat object of key to plain string. Keys match `^[a-z][a-z0-9_.]{0,80}$`. Plural variants use `key_one` and `key_other`. Values are at most 500 characters and must not contain `<`.

### Permission rule

Every `screens[]` and `admin[]` entry declares the permission needed to see it. A missing permission is refused by the schema.

## Breaking change

Yes, pre-1.0. Two optional fields tighten:

1. `screens[].permission` becomes required.
2. `admin[]` items change from path strings to objects.

In `public-surface.json` the stable entry for `schemas/plugin-manifest.schema.json` changes hash because the file changes. No plugin in this repository declares `screens` or `admin` today.

## Migration notes

No plugin under `plugins/` uses either field, so no in-repo migration is required. Authors who used the string form of `admin` move to the object form with `id`, `module`, `attach_to`, `permission` and `title_key`. Authors who publish screens add `permission` on every entry.

## Alternatives

1. **Keep string `admin` entries and add a parallel `admin_modules` field.** Rejected because two fields describe one concept.
2. **Compile settings and UI schemas in the browser.** Rejected by the strict content security policy; validation stays on the server.

## Discussion period

Draft, started 2026-12-08. The owner approved the field shapes and attachment-point list in the planning discussion on 2026-12-08. Open for recorded acceptance before the first public release discussion window applies.
