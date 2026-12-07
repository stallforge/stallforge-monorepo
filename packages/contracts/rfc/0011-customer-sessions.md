# Customer sessions and route policy

- Status: accepted
- Author: maintainers
- Date: 2026-12-07
- Affects: manifest schema, SDK surface, route layer, public API

## Summary

Add a runtime-owned customer session model (`customer_sessions` table, store-scoped session store and cookie authenticator), a `sessions` host area with `sessions.issue_customer` and `sessions.revoke_customer` guarded by a new manifest capability `sessions:customer`, a manifest route policy `customer` that injects `request.actor` for plugin handlers, an optional `credentials` flag for `publishable` routes, credentialed CORS response headers where declared, and an `idempotency: "none"` route manifest option so sign-in routes never replay without their cookie.

## Motivation

Customer-facing plugins need authenticated customer routes and persistent sessions without handling raw cookies or duplicating session storage. Previously, manifest policies allowed only `public`, `publishable` and permission strings (`resource:operation`), the route loader passed no `actor` to handlers and mapped unknown policy strings into permissions, the idempotency store stripped `set-cookie` headers from stored replays (and the manifest disallowed `idempotency: "none"`), and `publishable` CORS responses never emitted `access-control-allow-credentials`.

## Detailed design

### Storage and session store

- Additive migrations `packages/runtime/migrations/core/0140_customer_sessions.sql` and `packages/runtime/migrations/postgres/0140_customer_sessions_scope.sql` create table `customer_sessions` (`id`, `tenant_id`, `store_id`, `customer_id`, `secret_hash`, `created_at`, `expires_at`, `revoked_at`) with tenant and store scope policies and no IP or user-agent columns. An older release ignores the new table, keeping migrations backwards-compatible.
- `packages/runtime/src/auth/customer-sessions.mjs` (`createCustomerSessionStore`) persists only the tagged SHA-256 hash produced by `createCustomerSessions` (`packages/runtime/src/rbac/customer-session.mjs`), issues `sf_sid=sfc_<id>.<secret>; HttpOnly; Path=/; SameSite=Lax; Max-Age=<ttl>; Secure`, resolves tokens scoped strictly by `(id, tenant_id, store_id)`, revokes by `session_id` or `customer_id` (with optional `except_session_id`), and purges expired rows or rows revoked more than 7 days ago per scope.
- Because `SameSite=Lax` cookies are carried on cross-origin fetches only when storefront and API share a registrable site, storefronts on a distinct site remain outside this contract.

### Host sessions area and capability

- Add capability `"sessions:customer"` to `packages/contracts/schemas/plugin-manifest.schema.json` and `packages/contracts/types/manifest.d.ts`. The existing capabilities hash in `packages/runtime/src/loader/registry.mjs` includes the capability list automatically, so adding `sessions:customer` demands operator re-approval.
- Add `packages/runtime/src/host/sessions.mjs` (`createSessionsArea`) and wire it into `packages/runtime/src/kernel/services.mjs` (`hostOptions.areas.sessions` and `housekeeping.customerSessionsPurge`).
- Add `sessions.issue_customer(input: { customer_id: string; ttl_seconds?: number }): Promise<{ session_id: string; set_cookie: string; expires_at: string }>` and `sessions.revoke_customer(input: { session_id: string } | { customer_id: string; except_session_id?: string }): Promise<{ revoked: number; clear_cookie: string }>` to the SDK surface, facade (`sessions:customer`), types and fake host.
- Calling outside a store scope throws `precondition_failed`; invalid `customer_id` or `ttl_seconds` outside `300..2592000` throws `bad_input`. Every successful issue or revoke records an audit entry (`plugin.sessions.customer_issued` / `plugin.sessions.customer_revoked`) containing `session_id` and never the raw token or cookie.

### Manifest, route layer, loader and CORS gate

- Manifest (`schemas/plugin-manifest.schema.json`, `types/manifest.d.ts`, `src/manifest/validate.mjs`):
  - Extend `$defs/route_policy` to allow `customer` (keeping screen `$defs/policy` unchanged).
  - Add boolean `credentials` on routes (valid on `publishable` routes without `cache`; forbidden with `cache` via rule `credentials_no_cache`; forbidden on non-gated policies via `publishable_only`).
  - Extend route `idempotency` enum to `["required", "optional", "none"]`.
  - Routes with policy `customer` require `public_fields` and forbid `embed` (`customer_no_embed`) and `cache` (`customer_no_cache`).
- Route answer and `set-cookie` forwarding: `normalizeRouteAnswer` in `packages/plugin-sdk/src/host-contract.mjs` already preserves lower-cased headers and `buildResponse` in `packages/runtime/src/http/layer.mjs` already copies non-reserved headers including `set-cookie`. Because the idempotency store strips cookies from replays (`KEEP_HEADERS`), sign-in routes use `idempotency: "none"` so a replay never returns success without a cookie.
- Route layer (`packages/runtime/src/http/route.mjs`, `layer.mjs`, `publishable.mjs`, `loader/routes.mjs`, `loader/boot.mjs`, `kernel/assemble.mjs`, `tools/check-routes.mjs`):
  - `createRouteLayer` takes `authenticateCustomer` (wired from `services.customerSessions.authenticate` in `assemble.mjs`).
  - Customer routes run `route.prepare` (failing closed with 403 if missing, never entering the staff branch), call `authenticateCustomer`, return 401 when missing or not a customer actor, and preserve `cache-control: no-store`. Staff tokens are rejected on customer routes and customer cookies are rejected on staff routes.
  - `publishable` routes with `credentials: true` optionally attach a customer actor when present without rejecting anonymous callers.
  - `publishable.mjs` sends `access-control-allow-credentials: true` with exact Origin match and `Vary: Origin` on `customer` and `credentials` routes (preflight and actual responses) and omits it on ordinary publishable routes.
  - The route loader injects `request.actor = { type: 'customer', id, session_id }` for customer sessions only while keeping `cookie` and `authorization` headers withheld.

## Breaking change

No. Additive manifest values, SDK methods and runtime storage.

## Migration notes

Plugins exposing customer-authenticated routes declare `policy: "customer"` with `public_fields`. Public sign-in routes declare `policy: "publishable"`, `credentials: true`, and `idempotency: "none"`. Plugins issuing or revoking customer sessions declare capability `sessions:customer` and return the `set_cookie` or `clear_cookie` string in the route response `Set-Cookie` header.

## Alternatives

1. Plugin-managed session tables and custom session headers: forces each plugin to re-implement token hashing, cookie attributes and actor authentication, and prevents core routes from recognizing customer actors.
2. Treating customer sessions in the staff `sessions` table: increases risk of staff/customer privilege confusion.

## Discussion period

Accepted by the owner on 2026-12-07.
