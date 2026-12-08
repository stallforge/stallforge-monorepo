# @stallforge/cli

Author tooling for creating, testing, validating and publishing plugins.

The SDK scan used by validate is a guardrail and not a sandbox.

## Commands

- `create NAME [--type example|payment] [--slot SLOT] [--scope-value VALUE] [--license SPDX] [--dir FOLDER]` — make a plugin from a template
- `dev [DIR] [--once] [--call HANDLER] [--input JSON]` — load the plugin in the test host and reload on change
- `test [DIR]` — run the unit tests and the slot suite of every claimed slot
- `validate [DIR_OR_BUNDLE_FOLDER]` — check the manifest, the SDK range, the bundle scan and capability use
- `publish [DIR] [--out FOLDER] [--source-tag TAG]` — build the bundle twice and write the bundle folder and registry entry
- `pack BUNDLE_FOLDER [--out FILE] [--force]` — pack a bundle folder into one file for offline installs
- `doctor [DIR]` — check this machine and the plugin in the folder

## Bundle layout

`publish` writes one folder per plugin version under the output root (default `dist/`):

```
dist/NAME-VERSION/
  index.mjs            single-file ES module, minified, no source map, nothing external except node: built-ins
  plugin.json          the source manifest with entry set to index.mjs; every other key and the key order unchanged;
                       serialized as JSON.stringify(value, null, 2) plus one newline (UTF-8, LF)
  registry-entry.json  serialized the same way
```

`bundle.sha256` is the SHA-256 of the exact bytes of `index.mjs`; `manifest.sha256` is the SHA-256 of the exact bytes of `plugin.json` as written; both are lower-case hex. The same source builds to the same bundle bytes in any folder (two builds in different temporary folders are compared on every publish).

## Checks

- `npm test`
- `npm run lint`
- `npm run typecheck`
- `npm run brand:check`
- `npm run plan-ids:check`

## About the name

Stallforge is a placeholder product name until the owner confirms it is final.
