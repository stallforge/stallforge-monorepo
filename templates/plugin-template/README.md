# @stallforge/plugin-template

Private template folder the CLI copies out. Not published.

The bundler is configured in the command line tool, not in the template.

## Templates

- `example` — a starter plugin with a unit test and no slot claim
- `payment` — mirrors the SDK payment fixture and claims the payment slot
- `_common` — shared files merged into every template (package file, TypeScript config, readme, gitignore, manifest test)

Placeholders written as `__NAME__` in template files: `PLUGIN_NAME`, `LICENSE`, `SDK_PACKAGE`, `SDK_RANGE`, `CLI_PACKAGE`, `CLI_RANGE`, `CLI_NAME`.

Scripts `templates:check` and `templates:write` keep the payment template equal to the SDK payment fixture. The CLI ships its own copy of `src/index.mjs` and `templates/` in `packages/cli/template`; after any change here run `npm run templates:write -w @stallforge/cli`, and the CLI tests fail until you do.

## Checks

- `npm test`
- `npm run lint`
- `npm run typecheck`
- `npm run brand:check`
- `npm run plan-ids:check`
- `npm run templates:check`

## About the name

Stallforge is a placeholder product name until the owner confirms it is final.
