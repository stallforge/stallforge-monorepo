---
title: Caching
section: API
order: 20
---

# Caching

Public storefront `GET` routes can declare a response cache so browsing traffic avoids hitting the database on every request. Cart, checkout, and guest lookup routes never use this cache; they always read live server state so stale catalog data never affects order pricing.

See [Public API](api.md) for publishable keys, allow-lists, and storefront routes.

## Cached Storefront Routes

Only publishable `GET` routes declaring `cache` in their manifest are cached:

| Route | TTL | Cleared By |
| --- | --- | --- |
| `GET /plugins/catalog/store/products` | 60s | `catalog.changed`, `price.changed`, `stock.changed` |
| `GET /plugins/catalog/store/products/:id` | 60s | `catalog.changed`, `price.changed`, `stock.changed` |
| `GET /plugins/catalog/store/categories` | 300s | `catalog.changed` |
| `GET /plugins/catalog/store/collections` | 300s | `catalog.changed` |
| `GET /plugins/shipping-manual/store/regions` | 300s | `shipping.zones.changed` |

Routes without `cache` are never stored, and `embed` file routes cannot declare `cache`.

## Scope-Safe Cache Key Shape

Every entry key starts with `rm:<tenant>:<store>:<plugin>:<route>:` followed by the SHA-256 hex digest of the HTTP method, path, and sorted query string. Because tenant and store are always in the prefix, stores never share entries, and event invalidation clears every cached response under that prefix.

## Time to Live and Invalidation Events

Every `cache` declaration requires `ttl_seconds` (from `1` to `3600`). Once that server-clock TTL expires, the next request misses and recomputes the response.

When a write succeeds, the plugin emits an event listed in `invalidated_by`, and the runtime drops matching `rm:<tenant>:<store>:<plugin>:<route>:` entries while leaving other stores untouched. Failed writes must not emit invalidation events.

## Single Flight and Request Rules

Identical concurrent cache misses invoke the handler once and share the result across waiting callers without caching handler errors. The cache follows three rules:

- Only HTTP 200 JSON responses (after `public_fields` filtering) enter the cache.
- Requests carrying an `Authorization` or `Cookie` header bypass the cache for both reads and writes.
- Cached responses include `X-Cache` set to `hit` or `miss`, while cart, checkout, and lookup never set that header.

## Regions List Active Shipping Countries

`GET /plugins/shipping-manual/store/regions` returns the distinct country codes and English display names from **active shipping zones**. There is no separate region entity; the endpoint lists the countries your store ships to.
