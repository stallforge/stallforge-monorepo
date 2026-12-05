# Changelog

## Unreleased

### Added

- Subpath exports `host-contract`, `conformance`, `scan` and `slot-suites`; `testkit` is listed in the public surface.
- `HOST_LIMITS` and `createGuard`: a timeout, block detection and a breaker for every call into plugin code.
- The host contract: the methods every host implements, the route call shape and the error envelope for route errors.
- `runHostConformance` with a testkit adapter, and `scan` for plugin entries.

### Changed

- `loadPlugin` scans the entry before any slot claim or import and refuses a failing plugin with `precondition_failed`; `activate` runs under the guard.
- The testkit host guards every plugin call; a plugin that fails five calls in a row is deactivated and its calls answer `unavailable`.
- `baseManifest` asks for the current sdk range.

### Migration notes

A plugin entry that imports a file, network, process or other module outside the allowed list, or uses process.env, eval, new Function or a direct fetch, or calls an sdk method whose capability the manifest does not declare, is refused at load; bundle every dependency into the single file and declare every capability.

## 0.4.0

- Initial monorepo package version for the SDK with the fake host, loopback transport and slot suites.
