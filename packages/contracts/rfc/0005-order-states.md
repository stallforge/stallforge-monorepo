# Order states host area

- Status: accepted
- Author: maintainers
- Date: 2026-12-06
- Affects: SDK surface, host areas

## Summary

Plugins declare extra states and allowed transitions under the manifest `states` key. The host exposes a read-only `states` area (`sdk.states.list` and `sdk.states.check`) that unions those declarations across every active plugin so any plugin can ask whether a transition is allowed. No new capability is required; inactive plugins contribute nothing; there is no write path through the area.

## Motivation

The manifest schema already validates `states` (`add` and `transitions` per dimension), but nothing in the host enforced those declarations at call time. Putting the check only inside the orders plugin would miss states and transitions declared by other plugins. A shared host area is the only place that can see every active manifest.

## Detailed design

### Manifest

No schema change. Dimensions keep the existing property-name pattern (`^[a-z][a-z0-9_-]{0,40}$`). Each dimension may list `add` state names and `transitions` as `{ from, to }` pairs. Plugins do not declare a capability for this area.

### Host area

- `createStatesArea({ bridge })` reads active manifests through `bridge.list`, `bridge.isActive` and `bridge.manifestOf`.
- `states.list(dimension)` returns the sorted union of `add` names and the sorted unique `{ from, to }` pairs for that dimension from every active plugin. An unknown dimension name is `bad_input`.
- `states.check({ dimension, from, to })` returns `{ allowed: true }` when both names are in the union and some active manifest declares the pair; otherwise it fails `conflict` with the sorted list of states allowed from `from`.
- The area is read-only: there is no method that mutates declarations.

### SDK facade

- Method keys `states.list` and `states.check` map to capability `null` (no capability required).
- The facade, real host, fake host and scanner all treat a `null` METHODS entry as always allowed and never required in the manifest.
- Types: `Sdk.states` with `list` and `check`.

### Files

- `packages/contracts/rfc/0005-order-states.md`
- `packages/runtime/src/host/states.mjs`
- `packages/runtime/src/host/index.mjs`
- `packages/plugin-sdk/src/facade.mjs`
- `packages/plugin-sdk/src/host-fake.mjs`
- `packages/plugin-sdk/types/sdk.d.ts`

## Breaking change

No. Additive before the first public release: two SDK methods that need no capability, and a host area that only reads already-validated manifest fields.

## Migration notes

Plugin authors who extend order (or other) state machines keep declaring `states` in the manifest. Callers that need to validate a transition use `sdk.states.check`. Authors who only need the declared set use `sdk.states.list`. No capability entry is added or required.

## Alternatives

1. Enforce transitions only inside the orders plugin. Rejected: that plugin cannot see other plugins' `states` declarations, so cross-plugin extensions would be invisible to the check.
2. Add a `states:read` capability. Rejected: the area returns names only, is read-only, and every plugin that participates in order work would need the same declaration with no security benefit.

## Discussion period

Owner decision recorded 2026-12-06: read-only host `states` area with no capability, unioning active manifests. Accepted before the first public release, so the 14-day public discussion window for breaking changes does not yet apply.
