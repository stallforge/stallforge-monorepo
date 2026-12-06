---
title: Caching
section: API
order: 20
---

# Caching

Public storefront GET routes may declare a response cache so browsing traffic does not hit the database on every request. Cart, checkout and guest lookup never use this cache; they always read live server state, so a cached product list can never make checkout charge a stale price.

See [Public API](api.md) for publishable keys, allow-lists and the storefront routes themselves.

## What is cached

Only publishable GET routes that declare `cache` in the plugin manifest are cached. Today that is:

| Route | TTL | Cleared by |
| --- | --- | --- |
| `GET /plugins/catalog/store/products` | 60s | `catalog.changed`, `price.changed`, `stock.changed` |
| `GET /plugins/catalog/store/products/:id` | 60s | same |
| `GET /plugins/catalog/store/categories` | 300s | `catalog.changed` |
| `GET /plugins/catalog/store/collections` | 300s | `catalog.changed` |
| `GET /plugins/shipping-manual/store/regions` | 300s | `shipping.zones.changed` |

A route without `cache` is never stored. Embed file routes cannot declare `cache`.

## Key shape

Every entry key is:

`rm:<tenant>:<store>:<plugin>:<route>:` plus the SHA-256 hex of the method, path and sorted query string.

Tenant and store are always part of the key, so two stores never share an entry. The prefix before the digest is what event invalidation clears.

## Time to live

`ttl_seconds` is required on every `cache` declaration (1 to 3600). The runtime never stores an entry without a life. After that many seconds on the server clock, the next request is a miss and rebuilds the body.

## Invalidation events

When a mutation succeeds, the plugin emits the event named in `invalidated_by`. The runtime drops every entry under `rm:<tenant>:<store>:<plugin>:<route>:` for routes that list that event. Other stores are left alone. A failed write must not emit, so nothing is cleared on failure.

## Single flight

Identical concurrent misses run the handler once; the other callers wait for that result. A handler error is not stored.

## Request rules

- Only a 200 JSON body (after the public-fields allow-list) is stored.
- A request with an `Authorization` or `Cookie` header bypasses the cache entirely (no read, no write).
- Cached responses set `X-Cache: hit` or `X-Cache: miss`. Cart, checkout and lookup never set that header.

## What “region” means

`GET /plugins/shipping-manual/store/regions` returns the distinct country codes (and English display names) of **active shipping zones**. There is no separate region entity; the list is the countries the store ships to.
