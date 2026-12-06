# Once-only inbound events host area

- Status: accepted
- Author: maintainers
- Date: 2026-12-06
- Affects: manifest schema, SDK surface, host areas, idempotency

## Summary

The runtime already keeps an inbound events table that records each provider event once per tenant, store and source. Core code uses it; plugins cannot reach it. This RFC exposes that table to plugins through one read-write call, `sdk.inbound.once({ event_id })`, guarded by a new manifest capability `inbound:use`. The claim is always scoped to the calling plugin and the current store, so a plugin can never claim or probe another plugin's events.

## Motivation

A payment provider delivers the same webhook more than once: on retries, on timeouts and on purpose during replay attacks. The payment contract already asks a provider plugin to check for a duplicate in its own table with a `row_absent` precondition. That check lives inside one plugin's data. A shared, store-scoped once-only claim backed by a unique key in the host gives a second line that holds even when a plugin's own table is reset, migrated or written by a buggy handler, and it gives every plugin the same tested race behavior.

## Detailed design

### Manifest

- `inbound:use` is added to the capability enum in `schemas/plugin-manifest.schema.json` and to the `Capability` type in `types/manifest.d.ts`.
- A plugin without the capability gets `capability_denied` from the facade, the real host and the fake host, and the scanner reports `undeclared-capability` for a call written as `sdk.inbound.once`.

### Host area

- `createInboundArea({ inbound })` in `packages/runtime/src/host/inbound.mjs` takes the existing inbound events instance. That instance carries its own scope supplier (the current tenant and store), so the area takes no scope from the caller.
- `inbound.once({ event_id })` takes exactly one input object holding only `event_id`, a string of 1 to 200 characters; anything else is `bad_input`.
- The stored source is always `plugin:<caller name>`. The prefix keeps plugin claims apart from the provider-named sources that core code uses, and the caller name comes from the host, never from the input.
- The first call for an id answers `{ first: true }`; every later call with the same id, plugin and store answers `{ first: false }`. Concurrent first calls rely on the table's unique key: the loser of the race answers `{ first: false }`.
- The kernel wires the area beside `numbers` in the `areas` option passed to `createHostAreas`. Old rows are purged by the existing inbound housekeeping (seven days).

### SDK facade

- Method key `inbound.once` maps to capability `inbound:use`.
- Types: `Sdk.inbound` with `once(input: { event_id: string }): Promise<{ first: boolean }>`.
- The fake host in the test kit answers the same way, keyed by tenant, store, plugin and event id.

### Files

- `packages/contracts/rfc/0008-inbound-events.md`
- `packages/contracts/schemas/plugin-manifest.schema.json`
- `packages/contracts/types/manifest.d.ts`
- `packages/contracts/public-surface.json`
- `packages/runtime/src/host/inbound.mjs`
- `packages/runtime/src/kernel/services.mjs`
- `packages/plugin-sdk/src/facade.mjs`
- `packages/plugin-sdk/src/host-fake.mjs`
- `packages/plugin-sdk/src/surface.mjs`
- `packages/plugin-sdk/types/sdk.d.ts`

## Breaking change

No. Additive before the first public release: one SDK method and one manifest capability value.

## Migration notes

A provider plugin that handles webhooks declares `inbound:use` and calls `sdk.inbound.once({ event_id })` with the provider's event id after it verifies the signature. When the answer is `first: false` it checks its own table and acknowledges without changing anything when the event is already applied; a delivery whose first attempt stopped before committing is still applied. It keeps its own `row_absent` duplicate check, which keeps that change once-only.

## Alternatives

1. Require no capability, like the read-only `states` area. Rejected: this call writes a row, and a declared capability keeps the write visible in the manifest and the scanner.
2. Let the input name the source. Rejected: one plugin could then claim or probe another plugin's events, or a core provider source.
3. Rely only on the plugin's own duplicate check. Rejected: one line of defence inside the plugin's own data is the case this area exists to back up.

## Discussion period

Owner decision recorded 2026-12-06: expose the inbound events table to plugins through `sdk.inbound.once` with the `inbound:use` capability, the source `plugin:<name>` and no null-capability special case. Accepted before the first public release, so the 14-day public discussion window for breaking changes does not yet apply.
