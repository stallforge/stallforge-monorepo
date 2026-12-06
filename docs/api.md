---
title: Public API
section: API
order: 10
---

# Public API

## Store Resolution

A browser request to a publishable route resolves the store in this order:

1. `X-Publishable-Key` (preferred) — the key names the tenant and store, plus the allowed origins and routes.
2. Request host — when no key is present, an exact host mapping selects the store (used for embed file serving).

Alpha scope is one tenant and one store in normal operation. Catalog and customer rows stay scoped per store by the data layer. Per-store domain, settings and key resolution are built and proven with two stores. A tenant-shared catalog with per-store selection is not built. Customer sign-in routes do not exist yet; only the customer actor type, opaque token model and cookie helper are present. See [Orders](plugins/orders.md) for guest checkout and lookup, and [Start here](start-here.md) for a local run.

## Publishable Routes

A browser storefront reaches selected plugin routes through the `publishable` route policy. Those routes are authorized by a publishable key and an exact Origin match, not by a staff session.

### Declaring a publishable route

In the plugin manifest, set `policy` to `publishable` and name a response allow-list:

```json
{
  "method": "GET",
  "path": "/store/products",
  "handler": "listStoreProducts",
  "policy": "publishable",
  "public_fields": "public-fields.json",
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

### Public routes and fields

HTTP paths are `/plugins/<plugin><path>` from the manifest.

| Method | Path | Plugin | Allow-list fields (summary) |
| --- | --- | --- | --- |
| GET | `/plugins/catalog/store/products` | catalog | Product list: `items[]` with id, title, handle, description, images, tags, options, variants (id, sku, options, requires_shipping), plus `next_cursor`. Cached — see [Caching](caching.md) |
| GET | `/plugins/catalog/store/products/:id` | catalog | Same product fields as a single object. Cached — see [Caching](caching.md) |
| GET | `/plugins/catalog/store/categories` | catalog | Category list: `items[]` with id, name, handle, parent_id. Cached — see [Caching](caching.md) |
| GET | `/plugins/catalog/store/collections` | catalog | Collection list: `items[]` with id, name, handle. Cached — see [Caching](caching.md) |
| GET | `/plugins/shipping-manual/store/regions` | shipping-manual | Distinct ship-to countries from active zones: `items[]` with code, name. Cached — see [Caching](caching.md) |
| POST | `/plugins/cart/store/carts` | cart | Cart view: id, email, currency, addresses, shipping_option_id, lines, subtotal, shipping, tax, total. Create also returns `X-Cart-Token` once when the cart id entropy is below 80 random bits |
| GET | `/plugins/cart/store/carts/:id` | cart | Same cart view; requires `X-Cart-Token` when a token was issued |
| PUT | `/plugins/cart/store/carts/:id/lines/:variant_id` | cart | Same cart view |
| DELETE | `/plugins/cart/store/carts/:id/lines/:variant_id` | cart | Same cart view |
| PUT | `/plugins/cart/store/carts/:id/addresses` | cart | Same cart view |
| PUT | `/plugins/cart/store/carts/:id/shipping` | cart | Same cart view |
| GET | `/plugins/cart/store/carts/:id/shipping-options` | cart | `{ options: [{ rate_id, amount, currency, label }] }` |
| POST | `/plugins/orders/store/checkout` | orders | Order: id, number, state, payment_state, currency, subtotal, shipping_total, tax_total, total. Idempotency required; rate limit 1/s |
| POST | `/plugins/orders/store/checkout/start` | orders | Attempt: attempt_id, state, client, amount, currency. Body `{ cart_id, payment: { provider } }`; the Idempotency-Key is the attempt id. Idempotency required; rate limit 1/s |
| POST | `/plugins/orders/store/checkout/complete` | orders | The placed order (same fields as checkout) with 201, or 202 with attempt_id, state, status, code, redirect_url while the payment is still open. Body `{ attempt_id, payment: { token?, provider_payload? } }`. Idempotency required; rate limit 1/s |
| POST | `/plugins/orders/store/lookup` | orders | Same order fields. Body `{ number, email }`. Rate limit 1/s |

Staff routes under the same plugins are unchanged and never admit a publishable key.

### Guest order lookup

`POST /plugins/orders/store/lookup` takes `{ number, email }`. The handler finds the order by the indexed number, compares the email through the customers `match_email` service (constant-time), and returns the public order view. An unknown number and a wrong email return the same 404 body. The handler always runs one email comparison (against a fixed dummy when no order exists) and pads the response to a 250 ms floor so timing does not separate the cases. The response never includes email, addresses or the payment ledger. See [Orders](plugins/orders.md).

## Origins and Keys

A non-embed publishable route admits a browser request only when all of these hold:

1. The `X-Publishable-Key` header names an active key for a store (the key is never read from the query string and is never logged).
2. The `Origin` header matches one of the key's allowed origins exactly after lower-casing the scheme and host. There are no wildcards and no prefix matches. The string `null`, a missing Origin, and an empty allow-list all deny.
3. The route is inside the key's allowed-routes list, or that list is empty (empty means every publishable route for the store).

Every denial returns the same HTTP 403 body, whether the key is unknown, the origin is wrong, or the route is not allowed. On success the response sets `Access-Control-Allow-Origin` to the request Origin and `Vary: Origin`. Credentials are never allowed on that CORS response.

Preflight (`OPTIONS`) for an allowed origin answers with those CORS headers plus the allowed request headers `Content-Type`, `X-Publishable-Key`, `Idempotency-Key` and `Authorization`, and the route's methods.

An `embed` publishable GET route is the exception for file serving: the store is resolved from the request host only, no Origin check runs, and every non-GET method is refused.

## Keys, Limits and the Session Cookie

### Key kinds

| Kind | Who uses it | Shape | Scope |
| --- | --- | --- | --- |
| Publishable | Browser storefronts | `pk_` plus 43 base64url characters | One store; origins and allowed routes |
| Secret | Server-to-server | `<id>.<secret>` bearer | One store; acts as an `api-key` actor with RBAC roles |

Staff manage both kinds through `/api/keys/publishable` and `/api/keys/secret` with the `keys:read` and `keys:write` permissions. Create and rotate return the full value once; list and update never return a stored secret. Rotating a key revokes the previous value at once. An allowed origin that is not an exact origin (scheme plus host, optional port) is refused as `bad_input`.

### Rate limits

Publishable requests are limited **per key and per IP**. Every limiter bucket name includes the tenant and the store, so two stores that share a client IP never share a bucket. Cache keys that the runtime builds for public reads follow the same tenant and store rule.

| Route shape | Limit |
| --- | --- |
| Default publishable read | 10 requests per second per key and per IP |
| `idempotency: required`, or a declared `rate_limit` | That integer per second (checkout and lookup use `1`) |

An exceeded limit answers HTTP 429 with a `Retry-After` header. The limiter takes only an integer `per_second` of at least 1; there is no per-minute unit. A route's `rate_limit` value is an integer from 1 to 10000.

### Session cookie helper

`buildSessionCookie({ token, sameSite, secure, maxAgeSeconds })` returns a `Set-Cookie` value with `HttpOnly`, `Path=/`, the given `SameSite` (default `Lax`), `Secure` unless `secure` is explicitly `false` for local testing, and `Max-Age`. `SameSite=None` without `Secure` is refused. The token never appears in a log string produced by that helper. Customer sign-in routes that set the cookie arrive later; the helper is the pinned rule for those routes.
