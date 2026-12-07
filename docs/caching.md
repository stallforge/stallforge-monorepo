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

## Send Cache Headers and Purge Events

The route layer decides `Cache-Control` for each request after the handler runs, outside the response cache, so a stored body never fixes the header of a later request.

| Route and answer | `Cache-Control` | `Cache-Tag` | `Vary` |
| --- | --- | --- | --- |
| Publishable `GET` with `cache`, status 200, no `Authorization` and no `Cookie` header | `public, max-age=0, s-maxage=<ttl_seconds>` | `<plugin>:<handler>` | `Origin, X-Publishable-Key` |
| The same route, any other request or answer | `no-store` | none | handler value merged with `Origin` |
| Publishable route with no `cache` | `no-store` | none | handler value merged with `Origin` |
| Any non-public route (cart, checkout, account, admin) | `no-store`, whatever the handler sets | none | handler value |

`max-age=0` with `s-maxage` makes browsers revalidate on every use while a CDN keeps the answer for the time to live. Purge events reach CDNs and not browsers, so a browser `max-age` could show stale prices after a purge. `Cache-Tag` is not a standard header. A CDN plugin maps the tag to the header its provider reads, such as `Surrogate-Key`.

### Merge the Vary Header

The route layer unions the handler's `Vary` with the gate's `Vary: Origin`, so a handler that varies on `Accept-Language` keeps it. Tokens compare without case and the result is lower case.

### Declare No Cache When the Answer Varies on a Request Header

The cache key ignores request headers other than `Authorization` and `Cookie`. A route whose answer varies on any other request header, for example `Accept-Language`, therefore declares no `cache`. The host enforces this: it refuses to store an answer whose `Vary` names a header other than `Origin` and `X-Publishable-Key`, and it answers `no-store` instead of marking that answer public.

### Purge a CDN After an Event

When an event that a cached route lists in `invalidated_by` was delivered without a failure, the host appends `cache.purge_requested` for the same store. The payload holds the sorted route tags and the source event name, and nothing else:

```json
{ "tags": ["catalog:listStoreProducts"], "source_event": "catalog.product_changed" }
```

The host announces after delivery, so the data behind the event is committed before a CDN refetches. It announces nothing for the purge event itself or for the platform scope. A CDN plugin lists `cache.purge_requested` under `events.subscribes`, subscribes with `events.on` (the `cdn` slot shape declares no events), and maps `tags` to the header names its provider uses.

The local response cache still clears when the event is emitted, before the emitting transaction commits. A request in that window can refill the cache with old data until the time to live ends.
