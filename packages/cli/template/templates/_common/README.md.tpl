# __PLUGIN_NAME__

A plugin made with `__CLI_NAME__ create`. `plugin.json` is the manifest and `src/index.ts` is the code.

- `npm test` runs the unit tests, then the slot suite of every slot this plugin claims.
- `npm run validate` checks the manifest, the SDK range, the bundle scan and capability use.
- `npm run dev` loads the plugin in the test host and reloads it when a file changes.
- `npm run build` writes `dist/NAME-VERSION/` with the bundle, the manifest and the registry entry.

Import only types from the SDK in plugin code (`import type`); the host passes the SDK in through `ctx`. Declare every
capability in `plugin.json`: `validate` fails on a capability the code uses but the manifest does not declare.
