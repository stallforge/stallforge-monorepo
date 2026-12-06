# Changelog

## Unreleased

Nothing yet.

## 0.4.0

The first monorepo version of the SDK, with the fake host, loopback transport and slot suites, the adjust operation, the numbers area, suite input defaults and the database-driver scan profile.

### Added

- `sdk.data.adjust` (capability `data:own`): a guarded atomic change of one row, also usable inside `sdk.data.batch`.
- `sdk.numbers.allocate` and `sdk.numbers.void` (capability `numbers:use`), and `createHost({ numberSeries })` on the fake host.
- `scan(source, { profile: 'database-driver' })` and `loadPlugin({ scanProfile })`: an opt-in profile that additionally allows the built-ins in `DRIVER_NODE_BUILTINS` and `process.env`. Exports `SCAN_PROFILES` and `DRIVER_NODE_BUILTINS`. Everything else stays refused.
- `runPluginCases` and `runSlotSuite` accept `inputDefaults`, merged under each case input after the shape check.
- Subpath exports `host-contract`, `conformance`, `scan` and `slot-suites`; `testkit` is listed in the public surface.
- `HOST_LIMITS` and `createGuard`: a timeout, block detection and a breaker for every call into plugin code.
- The host contract: the methods every host implements, the route call shape and the error envelope for route errors.
- `runHostConformance` with a testkit adapter, and `scan` for plugin entries.
- Shape-driven slot suites: `defineSuite` reads the slot shape from the contracts package, `runPluginCases` runs its cases against a fresh load of the plugin, and `runSlotSuite` runs the host and plugin cases in one call.
- Nineteen in-memory reference plugins, one per slot that had no handler shape, and a check (`slot-suites:check`) that fails when a slot has no shape, no plugin case, no reference plugin or a failing reference plugin.

### Changed

- The `database` reference plugin answers the whole 0.3.0 shape and asks for the current sdk range.
- `loadPlugin` scans the entry before any slot claim or import and refuses a failing plugin with `precondition_failed`; `activate` runs under the guard.
- The testkit host guards every plugin call; a plugin that fails five calls in a row is deactivated and its calls answer `unavailable`.
- `baseManifest` asks for the current sdk range.
- No slot suite reports shape pending any more.

### Migration notes

A database provider must export the ten handlers of the 0.3.0 database shape. Hosts that enumerate `METHODS` gain `data.adjust`, `numbers.allocate` and `numbers.void`. The default scan is unchanged; a host applies the `database-driver` profile only to a bundle it has pinned by hash. A plugin entry that imports a file, network, process or other module outside the allowed list, or uses process.env, eval, new Function or a direct fetch, or calls an sdk method whose capability the manifest does not declare, is refused at load; bundle every dependency into the single file and declare every capability. A plugin for any of the 19 slots is now judged by the cases of its shape; run the slot suite (`runSlotSuite`) before publishing.
