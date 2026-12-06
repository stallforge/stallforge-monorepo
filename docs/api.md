---
title: Public API
section: API
order: 10
---

# Public API

## Publishable Routes

A browser storefront reaches selected plugin routes through the `publishable` route policy. Those routes are authorized by a publishable key and an exact Origin match, not by a staff session.

### Declaring a publishable route

In the plugin manifest, set `policy` to `publishable` and name a response allow-list:

```json
{
  "method": "GET",
  "path": "/store/products",
  "handler": "listProducts",
  "policy": "publishable",
  "public_fields": "public-fields/products.json",
  "rate_limit": 60
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `public_fields` | yes | Relative path of a JSON allow-list file inside the plugin folder |
| `embed` | no | `true` only on GET: resolved by host for file serving, with no Origin check |
| `rate_limit` | no | Integer requests per second per client, from 1 to 10000 |

`public_fields`, `embed` and `rate_limit` are refused on any route whose policy is not `publishable`. Screen permissions never accept `publishable`.

### Allow-list file format

The file is a JSON object with an `allow` list of dotted paths. An empty list is refused at load.

```json
{
  "allow": ["id", "title", "items[].id", "items[].price.amount"]
}
```

- A dotted name keeps that field.
- `[]` after a name means each element of that array.
- Naming an object or array keeps its whole subtree.
- Every field not named is removed from the handler response, including fields nested inside arrays.

Manifest validation stays pure: it checks the shape only. The loader and the plugin validate command call `checkPublicFieldFiles` to confirm each allow-list path is a regular file inside the plugin folder.

## Origins and Keys

A non-embed publishable route admits a browser request only when all of these hold:

1. The `X-Publishable-Key` header names an active key for a store (the key is never read from the query string and is never logged).
2. The `Origin` header matches one of the key's allowed origins exactly after lower-casing the scheme and host. There are no wildcards and no prefix matches. The string `null`, a missing Origin, and an empty allow-list all deny.
3. The route is inside the key's allowed-routes list, or that list is empty (empty means every publishable route for the store).

Every denial returns the same HTTP 403 body, whether the key is unknown, the origin is wrong, or the route is not allowed. On success the response sets `Access-Control-Allow-Origin` to the request Origin and `Vary: Origin`. Credentials are never allowed on that CORS response.

Preflight (`OPTIONS`) for an allowed origin answers with those CORS headers plus the allowed request headers `Content-Type`, `X-Publishable-Key`, `Idempotency-Key` and `Authorization`, and the route's methods.

An `embed` publishable GET route is the exception for file serving: the store is resolved from the request host only, no Origin check runs, and every non-GET method is refused.
