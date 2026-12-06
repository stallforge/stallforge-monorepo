# Route response cache

- Status: draft
- Author: maintainers
- Date: 2026-12-06
- Affects: manifest schema, public API

## Summary

A publishable GET route may declare `cache: { ttl_seconds, invalidated_by }`. The runtime serves matching anonymous browser reads from an in-process response cache keyed by tenant and store, drops entries when a listed event is emitted for that store, and always expires every entry after the declared time to live.

## Motivation

Storefront browsing (catalog, categories, ship-to regions) repeats the same GETs. Hitting the database on every request is wasteful, but a long time to live alone would show stale prices and stock. The storefront needs a short-lived cache that mutations can clear immediately through the events they already emit.

## Detailed design

### Manifest

- A route may set `cache` with required `ttl_seconds` (integer 1 to 3600) and `invalidated_by` (1 to 10 event names).
- `cache` is allowed only on a publishable GET that is not `embed`. The manifest validator refuses it otherwise.
- Cart, checkout and guest lookup routes declare no `cache`.

### Runtime

- Only the public route layer caches. Keys are `rm:<tenant>:<store>:<plugin>:<route>:` plus the SHA-256 hex of method, path and sorted query, so every key includes tenant and store and stays under the cache key length limit.
- Only a 200 JSON body (after the field allow-list) is stored. A request with `Authorization` or a `Cookie` header is never read from or written to the cache. Other status codes are never stored.
- A hit returns the stored body with `X-Cache: hit`; a miss with `X-Cache: miss`. The entry expires after `ttl_seconds` on the injected clock.
- When a declared event arrives for tenant T and store S, every entry under `rm:T:S:<plugin>:<route>:` for each route that lists that event is cleared; other stores are untouched.
- Concurrent identical misses run the handler once (single flight). A handler error is not stored.
- The existing in-process cache (already wrapped for multi-process invalidation on PostgreSQL) backs the entries; no new runtime dependency.

### Scope note

"Region" in the public shipping route means the distinct countries a store ships to (active shipping zones). There is no separate region entity.

## Breaking change

No. Additive before the first public release: one optional route field and runtime behaviour used only when that field is set.

## Migration notes

Plugin authors who expose cacheable storefront GETs add `cache` with a time to live and the events their mutations emit. Existing routes without `cache` are unchanged.

## Alternatives

1. Cache only by time to live. Rejected: price and stock changes would wait for the full life.
2. A separate cache service or Redis. Rejected: the core runtime allow-list forbids new dependencies; the in-process cache already exists and already fans invalidation across processes.
3. Cache cart or checkout reads. Rejected: checkout must always use the server price; a cached list must never feed a stale charge.

## Discussion period

Draft recorded 2026-12-06. The 14-day public discussion window for breaking changes does not yet apply.
