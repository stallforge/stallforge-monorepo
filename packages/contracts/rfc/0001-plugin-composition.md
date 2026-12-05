# Plugin composition

- Status: accepted
- Author: maintainers
- Date: 2026-12-06
- Affects: manifest schema, SDK surface, idempotency

## Summary

Plugins that own separate tables compose through the host: a plugin reaches a slot provider with `slots.call` (capability `slots:call`) and reaches another plugin's declared service with `plugins.call` (capability `plugins:call`). There is no cross-plugin transaction. Multi-plugin work uses an attempt row and an idempotent finish step. Nested calls are limited to depth 8 and always run in the caller's tenant and store scope.

## Motivation

Core commerce is one plugin per domain on the same SDK as community plugins. Each plugin may touch only its own tables. Without a host-mediated call path, a checkout that spans catalog, pricing, inventory, cart and orders cannot be built without either merging those domains into one plugin or letting core code read plugin tables. Both break the isolation rules. Plugin authors also need a single money helper export so minor-unit math is not reimplemented per plugin.

## Detailed design

### Manifest

- Capability enum gains `slots:call` and `plugins:call`.
- Top-level `services` is an optional array (max 50). Each entry is `{ name, handler }` with `name` matching `^[a-z][a-z0-9_]{0,40}$` and `handler` using the existing handler pattern. `additionalProperties` stays false.
- Each `routes` item may set optional `idempotency` to `required` or `optional`.
- Cross-field rules after schema validation: service names unique within a manifest; handler names unique within `services`; a manifest that lists `plugins:call` must declare at least one `dependencies` entry.
- No manifest key may name another plugin's table. Plugins link rows by storing ids returned from another plugin's service. Physical table names stay prefixed per plugin (`physicalTableName`), so two plugins can declare the same logical table name without colliding.

### SDK facade

- Method keys `slots.call` and `plugins.call` map to capabilities `slots:call` and `plugins:call`.
- `plugins.call({ plugin, service, input })` reaches a callee only when the callee is listed in the caller's `dependencies` and the service is listed in the callee's `services`.
- `slots.call({ slot, handler, input, provider })` reaches the plugin claiming that slot. A multi-mode slot without `provider` is `bad_input`.
- Call depth is capped at 8. Deeper nesting fails with `unavailable` and a message that names the depth limit. Cycles are cut by the same limit.
- Calls inherit the caller's tenant and store scope. Results are plain data only.

### Saga rule

`data.batch` is atomic only inside one plugin's tables. A checkout (or any multi-plugin workflow) records an attempt, calls each owning plugin in turn, and finishes with an idempotent finalize. Reconciliation covers partial failure. There is no host transaction that spans plugins.

### Money

The SDK re-exports the contracts money helpers (`calculate`, `allocate`, `roundDiv`, `parseMinor`, `exponentFor`, `EXPONENTS`) on the plugin-sdk `money` subpath so every plugin uses the same minor-unit arithmetic.

### Files

- `packages/contracts/schemas/plugin-manifest.schema.json`
- `packages/contracts/src/manifest/validate.mjs`
- `packages/contracts/types/manifest.d.ts`
- `packages/plugin-sdk/src/facade.mjs`
- `packages/plugin-sdk/src/host-fake.mjs`
- `packages/plugin-sdk/src/money.mjs`

## Breaking change

No. This is additive before the first public release: new capability values, a new optional `services` key, an optional route `idempotency` field, and new SDK methods. Existing manifests and plugins keep working unchanged.

## Migration notes

Plugin authors who need to call another plugin declare `plugins:call`, list the callee under `dependencies`, and call `sdk.plugins.call`. Authors who need a slot provider declare `slots:call` and call `sdk.slots.call`. Authors who expose a service list it under `services`. Mutating routes that must be idempotent set `idempotency: "required"`. Money math should import from the plugin-sdk `money` subpath.

## Alternatives

1. One required `commerce` plugin owning catalog, pricing, inventory, cart, orders and customers. Rejected: it collapses the per-domain plugin list and weakens the claim that core plugins prove the SDK.
2. A checkout orchestrator in the runtime that reads every domain's tables. Rejected: core would read plugin tables, breaking "plugins import only the SDK" and data isolation.

## Discussion period

Owner decision recorded 2026-12-06: host-mediated slot calls and declared service calls, with capability names `slots:call` and `plugins:call` and the `services` key unchanged. Accepted before the first public release, so the 14-day public discussion window for breaking changes does not yet apply.
