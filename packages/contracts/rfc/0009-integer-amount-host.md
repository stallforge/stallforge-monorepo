# Integer amounts in JSON request bodies to one declared host

- Status: accepted
- Author: maintainers
- Date: 2026-12-06
- Affects: manifest schema, money rules

## Summary

The host refuses a JSON request body that holds a number in a money-named field, because platform money travels as strings of integer minor units. Some payment providers document their request `amount` as a JSON integer and refuse a string. This RFC adds one optional manifest field, `network.integer_amount_host`, that names exactly one of the plugin's declared domains. For JSON request bodies sent to that host only, a non-negative safe integer in a field named exactly `amount` passes the money check. Every other rule stays in force.

## Motivation

The Razorpay orders, capture and refund calls take `amount` as a JSON integer in the smallest currency unit. Their documented errors refuse a string (`"100"`) and ask for a JSON body. A plugin calling them through `sdk.network.fetch` gets `bad_input` with reason `money_not_string`. Form-encoded bodies would avoid the check, but the provider does not document them. A plugin author needs a way to send the documented body without weakening the money rule for anyone else.

## Detailed design

### Manifest

- `network.integer_amount_host` is an optional string with the same pattern as an entry of `network.domains`, added to `schemas/plugin-manifest.schema.json` and to `PluginManifest['network']` in `types/manifest.d.ts`.
- Cross-check in `src/manifest/validate.mjs`: the value must be one of `network.domains`; otherwise the manifest is refused with rule `reference` at `/network/integer_amount_host`.
- `normalizeManifest` keeps the field when it is set and leaves it out otherwise.
- There is no list form. A plugin that needs a second host needs a new RFC.

### Host network area

Applies to `packages/runtime/src/host/network.mjs` and the test kit's fake host in `packages/plugin-sdk/src/host-fake.mjs`, which answer the same way.

- When the request host equals the calling plugin's `network.integer_amount_host`, the host checks a copy of the parsed JSON body in which every field named exactly `amount` that holds a non-negative safe integer is read as its digit string. The money and date rules then run on that copy as before.
- The body is sent unchanged, so the provider receives the integer it documents.
- Still refused for that host: a float, a negative number or an unsafe integer in `amount`, and a number in any other money-named field (`price`, `total`, `tax`, `captured`, `refunded`, `*_amount`, `*_minor`).
- Still refused for every other host of the same plugin, and for every plugin that does not declare the field: a number in `amount`, exactly as today.
- Answers are not affected. A plugin reads a provider answer that holds numeric money with `response: "text"` and converts it itself.

### Files

- `packages/contracts/rfc/0009-integer-amount-host.md`
- `packages/contracts/schemas/plugin-manifest.schema.json`
- `packages/contracts/types/manifest.d.ts`
- `packages/contracts/src/manifest/validate.mjs`
- `packages/contracts/public-surface.json` (file hashes)
- `packages/runtime/src/host/shape.mjs`, `packages/runtime/src/host/network.mjs`
- `packages/plugin-sdk/src/shape.mjs`, `packages/plugin-sdk/src/host-fake.mjs`

## Breaking change

No. One optional manifest field; behavior without it is unchanged.

## Migration notes

A plugin whose provider takes `amount` as a JSON integer declares that provider's domain in `network.domains` and again in `network.integer_amount_host`, then sends the integer in the JSON body. The plugin keeps money as digit strings everywhere else and converts only when it builds that request.

## Alternatives

1. Form-encoded bodies. Rejected: the provider does not document them, and its errors expect a JSON integer.
2. A host-wide switch for all plugins. Rejected: it removes the guard for every plugin and every host.
3. A list of allowed money fields per host. Rejected for now: one field on one host is the only known need, and a narrower rule is easier to review.
4. Let the plugin mark a value as an integer amount inside the body. Rejected: it changes the fetch input shape for every plugin and is easier to misuse.

## Discussion period

Owner decision recorded 2026-12-06: add a narrow, declared host exception that allows integer `amount` values in JSON request bodies to exactly one declared host, with the default refusal unchanged for every other plugin and host. Accepted before the first public release, so the 14-day public discussion window for breaking changes does not yet apply.
