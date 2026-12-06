# Publishable route policy

- Status: draft
- Author: maintainers
- Date: 2026-12-06
- Affects: manifest schema, public API

## Summary

A new route policy value `publishable` lets a browser storefront call selected plugin routes with a publishable key and an exact Origin match, instead of a staff session. Every such route names a JSON response allow-list file. An optional `embed` flag (GET only) serves files resolved by host without an Origin check. An optional `rate_limit` sets an integer requests-per-second ceiling.

## Motivation

A public storefront needs catalog, cart and checkout endpoints that a customer browser can call. Reusing `public` would skip key, origin and field control. Requiring a staff permission would force every shopper through admin auth. The storefront needs a third kind: keyed, origin-bound, and field-filtered.

## Detailed design

### Manifest

- Route `policy` uses a separate `$defs/route_policy` that accepts `public`, `publishable` or `plugin:action`. Screen `permission` keeps the existing `$defs/policy` and still refuses `publishable`.
- A publishable route must set `public_fields` to a safe relative path of a JSON allow-list in the plugin folder. It may set `embed` (boolean; GET only) and `rate_limit` (integer 1 to 10000, requests per second).
- Those three fields are refused on any non-publishable route.
- `validateManifest` stays pure and reads no plugin folder. `checkPublicFieldFiles(manifest, dir)` confirms each allow-list path is a regular file inside the plugin folder; a missing file, a directory or a symlink that leaves the folder is refused there.

### Origin rule

Every publishable route that is not `embed` requires an exact Origin match against the key's allowed origins list. There are no wildcards, no suffix rules and no normalisation of the request value. An empty list allows no browser Origin. The `embed` exception is GET-only file serving resolved by host, with no Origin check. This choice is recorded here for owner review.

### Allow-list file

The file is `{ "allow": ["id", "items[].price.amount", ...] }`. Dotted paths name fields; `[]` means each element of an array. Naming an object keeps that whole subtree. An allow-list that names no field is a load error.

### Runtime follow-on

Store resolution (key first, then host), the HTTP gate, key management and public routes are separate work. Until the gate is wired, a publishable route fails closed like any non-public policy.

## Breaking change

No. Additive before the first public release: a new policy value, three optional route fields used only with that value, and a new exported helper.

## Migration notes

Plugin authors who expose browser storefront routes declare `policy: "publishable"`, point `public_fields` at an allow-list file in the plugin folder, and optionally set `embed` or `rate_limit`. Existing `public` and permission routes are unchanged.

## Alternatives

1. Reuse `public`. Rejected: it has no key, origin or response field control.
2. Put publishable into the shared `policy` def used by screens. Rejected: a screen permission of `publishable` would then validate, which is meaningless and unsafe to allow by accident.
3. Check allow-list file existence inside `validateManifest`. Rejected: the validator must stay pure and must not read the plugin folder.

## Discussion period

Draft recorded 2026-12-06. The Origin exact-match rule and the embed exception are open for owner review before the first public release; the 14-day public discussion window for breaking changes does not yet apply.
