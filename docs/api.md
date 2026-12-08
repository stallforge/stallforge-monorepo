---
title: Public API
section: API
order: 10
---

# Public API

## Resolve Store Scope on Public Routes

A browser request to a publishable route resolves the store in this order:

1. `X-Publishable-Key` (preferred) names the tenant and store, along with the allowed origins and allowed routes.
2. The request `Host` header selects a store via an exact host mapping when no publishable key is present, which embed file routes use.

Alpha scope targets one tenant and one store in normal operation, while the data layer scopes catalog and customer rows per store and two-store domain, settings, and key resolution are tested. A tenant-shared catalog with per-store selection is not built yet, and customer sign-in routes do not exist yet beyond the customer actor, opaque token model, and cookie helper. See [Orders](plugins/orders.md) for guest checkout and lookup, and [Start Here](start-here.md) for a local run.

## Declare Publishable Routes

Browser storefronts reach selected plugin routes through the `publishable` route policy, which authorizes via a publishable key and exact `Origin` header rather than a staff session.

In a plugin manifest, set `policy` to `publishable` and provide a response allow-list file:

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
| `public_fields` | yes | Relative path to a JSON allow-list file inside the plugin folder |
| `embed` | no | When `true` on `GET`, resolves store by host for file serving without an `Origin` check |
| `rate_limit` | no | Integer requests per second per client, from `1` to `10000` |

Manifest validation refuses `public_fields`, `embed`, and `rate_limit` on any route whose policy is not `publishable`, and screen permissions never accept `publishable`.

### Allow-List File Format

An allow-list file is a JSON object containing an `allow` array of dotted paths. Empty lists fail validation at load.

```json
{
  "allow": ["id", "title", "items[].id", "items[].price.amount"]
}
```

- A dotted name keeps that field.
- `[]` after a name applies the path rule to each element of that array.
- Naming an object or array keeps its entire subtree.
- Every field omitted from the list is stripped from the response, including nested fields inside arrays.

Manifest validation checks only the JSON shape, while the loader and `stallforge validate` call `checkPublicFieldFiles` to ensure every allow-list path points to a regular file inside the plugin folder.

### Public Storefront Routes and Allowed Fields

Storefront plugin HTTP paths use `/plugins/<plugin><path>` from each manifest:

| Method | Path | Plugin | Allowed Fields and Notes |
| --- | --- | --- | --- |
| `GET` | `/plugins/catalog/store/products` | `catalog` | `items[]` (`id`, `title`, `handle`, `description`, `images`, `tags`, `options`, `available`, `price`, `variants` with `id`, `sku`, `options`, `requires_shipping`, `price`) and `next_cursor`. Optional `currency` query. Cached via [Caching](caching.md) |
| `GET` | `/plugins/catalog/store/products/:id` | `catalog` | Single product object with the same fields, including per-variant `price` when `currency` is set. Cached via [Caching](caching.md) |
| `GET` | `/plugins/catalog/store/products/by-handle/:handle` | `catalog` | Same product fields; may answer `301` with `{ redirect }` for an old handle |
| `GET` | `/plugins/catalog/store/catalog/search` | `catalog` | Search page with `items`, `next_cursor`, and `truncated`; supports `currency` |
| `GET` | `/plugins/catalog/store/categories` | `catalog` | `items[]` (`id`, `name`, `handle`, `parent_id`). Cached via [Caching](caching.md) |
| `GET` | `/plugins/catalog/store/collections` | `catalog` | `items[]` (`id`, `name`, `handle`). Cached via [Caching](caching.md) |
| `GET` | `/plugins/catalog/store/collections/by-handle/:handle` | `catalog` | Single collection; may answer `301` with `{ redirect }` |
| `GET` | `/plugins/shipping-manual/store/regions` | `shipping-manual` | Distinct ship-to countries from active zones as `items[]` (`code`, `name`). Cached via [Caching](caching.md) |
| `POST` | `/plugins/cart/store/carts` | `cart` | Cart view (`id`, `email`, `currency`, `shipping_address`, `billing_address`, `shipping_option_id`, `lines`, `subtotal`, `shipping`, `tax`, `discount_total`, `adjustments[]` with `kind`, `label`, `amount`, and `total`). Returns `X-Cart-Token` once because cart ids have under 80 random bits |
| `GET` | `/plugins/cart/store/carts/:id` | `cart` | Same cart view; requires `X-Cart-Token` when issued |
| `PUT` | `/plugins/cart/store/carts/:id/lines/:variant_id` | `cart` | Same cart view; requires `X-Cart-Token` |
| `DELETE` | `/plugins/cart/store/carts/:id/lines/:variant_id` | `cart` | Same cart view; requires `X-Cart-Token` |
| `PUT` | `/plugins/cart/store/carts/:id/addresses` | `cart` | Same cart view; requires `X-Cart-Token` |
| `PUT` | `/plugins/cart/store/carts/:id/shipping` | `cart` | Same cart view; requires `X-Cart-Token` |
| `GET` | `/plugins/cart/store/carts/:id/shipping-options` | `cart` | `{ options: [{ rate_id, amount, currency, label }] }`; requires `X-Cart-Token` |
| `POST` | `/plugins/promotions/store/carts/:id/promotion` | `promotions` | `{ code, type, label }` for a body of `{ code }`; requires `X-Cart-Token`. The discount itself appears in the cart view |
| `DELETE` | `/plugins/promotions/store/carts/:id/promotion` | `promotions` | `{ removed }`; requires `X-Cart-Token` |
| `GET` | `/plugins/orders/store/checkout/policy` | `orders` | Checkout policy (`consent_required`, `policy_version`, `terms_url`, `privacy_url`, `marketing_offered`). See [Orders](plugins/orders.md) |
| `POST` | `/plugins/orders/store/checkout` | `orders` | Order (`id`, `number`, `state`, `payment_state`, `currency`, `subtotal`, `shipping_total`, `tax_total`, `total`). Optional `consent` object. Requires `Idempotency-Key`; rate limit `1` req/s |
| `POST` | `/plugins/orders/store/checkout/start` | `orders` | Attempt (`attempt_id`, `state`, `client`, `amount`, `currency`). Takes `{ cart_id, payment: { provider }, consent? }`, using `Idempotency-Key` as the attempt id; rate limit `1` req/s |
| `POST` | `/plugins/orders/store/checkout/complete` | `orders` | Returns HTTP 201 with the placed order, or HTTP 202 with `attempt_id`, `state`, `status`, `code`, and `redirect_url` while payment remains open. Takes `{ attempt_id, payment: { token?, provider_payload? } }`; requires `Idempotency-Key`; rate limit `1` req/s |
| `POST` | `/plugins/orders/store/lookup` | `orders` | Same order fields for `{ number, email }`; rate limit `1` req/s |
| `GET` | `/store/payment-origins` | core | Payment origins for storefront CSP. See [Read Declared Payment Origins](#read-declared-payment-origins) |

The same operations, with request and answer shapes, are in the [API Reference](api-reference.md), which is generated from one OpenAPI document.

### Customer Routes

Customer account routes use the `customer` policy (publishable key plus `sf_sid` session cookie) unless noted. Field lists live in [Customer Accounts](plugins/customer-accounts.md).

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/plugins/customer-accounts/customers/register` | Publishable; answers `202` whether or not the email is new |
| `POST` | `/plugins/customer-accounts/customers/sign-in` | Publishable; sets `sf_sid` |
| `POST` | `/plugins/customer-accounts/customers/request-password-reset` | Publishable; answers `202` either way |
| `POST` | `/plugins/customer-accounts/customers/reset-password` | Publishable |
| `POST` | `/plugins/customer-accounts/customers/verify-email` | Publishable |
| `POST` | `/plugins/customer-accounts/customers/request-email-verification` | Customer session |
| `POST` | `/plugins/customer-accounts/customers/sign-out` | Customer session; clears `sf_sid` |
| `GET` | `/plugins/customer-accounts/customers/me` | Customer session |
| `PATCH` | `/plugins/customer-accounts/customers/me` | Customer session |
| `GET` | `/plugins/customer-accounts/customers/me/addresses` | Customer session |
| `POST` | `/plugins/customer-accounts/customers/me/addresses` | Customer session |
| `PATCH` | `/plugins/customer-accounts/customers/me/addresses/:id` | Customer session |
| `DELETE` | `/plugins/customer-accounts/customers/me/addresses/:id` | Customer session |
| `GET` | `/plugins/customer-accounts/customers/me/orders` | Customer session |
| `GET` | `/plugins/customer-accounts/customers/me/orders/:id` | Customer session |
| `POST` | `/plugins/customer-accounts/customers/me/claim-guest-orders` | Customer session |
| `POST` | `/plugins/customer-accounts/customers/me/deletion-request` | Customer session; requires `Idempotency-Key` |
| `POST` | `/plugins/customer-accounts/customers/me/export-data` | Customer session; requires `Idempotency-Key` |

Staff routes under the same plugins never accept a publishable key.

## Read Declared Payment Origins

`GET /store/payment-origins` is a core publishable route. Call it with the same `X-Publishable-Key` and exact `Origin` rules as every other storefront route. The answer lists the exact `https` origins that active plugins declared for payment, so a storefront can build a content security policy from the API alone.

The response shape is:

```json
{
  "items": [
    {
      "plugin": "pay-example",
      "script_src": ["https://js.pay.example"],
      "frame_src": ["https://js.pay.example", "https://3ds.pay.example"],
      "connect_src": ["https://api.pay.example"],
      "img_src": [],
      "style_src": [],
      "font_src": []
    }
  ],
  "combined": {
    "script_src": ["https://js.pay.example"],
    "frame_src": ["https://3ds.pay.example", "https://js.pay.example"],
    "connect_src": ["https://api.pay.example"],
    "img_src": [],
    "style_src": [],
    "font_src": []
  }
}
```

The six directive names are `script_src`, `frame_src`, `connect_src`, `img_src`, `style_src`, and `font_src`. Only exact lower-case `https` origins with an optional port pass through. Wildcards, paths, query strings, fragments, user info, `http`, uppercase hosts, and IP literals are dropped and never repaired. Each directive keeps at most 20 origins per plugin and 100 origins in `combined`, sorted for a stable answer. Plugins that are not active, or that declare nothing valid, add nothing. When no plugin contributes, the answer is `{ "items": [], "combined": { every list empty } }`. Successful answers set `cache-control: public, max-age=30`.

A storefront should build its policy per request from `combined`, append those lists only on the checkout page, and show no payment form when the request fails. A plugin with no declared origins adds nothing. The starter shows an error and keeps the order button unavailable when this answer cannot be loaded.

### Look Up Guest Orders Safely

`POST /plugins/orders/store/lookup` accepts `{ number, email }`, fetches the order by its indexed number, compares the email in constant time through the customers `match_email` service, and returns the public order fields without `email`, addresses, or payment ledger rows. Unknown order numbers and mismatched emails return the same HTTP 404 body, always run one comparison (using a dummy string when missing), and pad responses to a 250 ms floor so timing does not distinguish them. See [Orders](plugins/orders.md) for staff order routes.

## Enforce Exact Origins and Publishable Keys

Non-embed publishable routes accept a browser request only when all three conditions pass:

1. `X-Publishable-Key` names an active key for a store (query strings are ignored, and keys are never logged).
2. `Origin` matches one of the key's allowed origins exactly after lowercasing scheme and host, with no wildcards or prefix matching (`null`, missing `Origin`, and empty allow-lists always deny).
3. The route appears in the key's `allowed_routes` list, or `allowed_routes` is empty (meaning every publishable route for that store).

Every denial returns the same HTTP 403 response regardless of whether the key, origin, or route failed. Successful responses set `Access-Control-Allow-Origin` to the request origin and `Vary: Origin`, and never allow credentials. CORS `OPTIONS` preflight responses for allowed origins return those headers along with `Content-Type`, `X-Publishable-Key`, `Idempotency-Key`, and `Authorization` as allowed request headers.

An `embed` publishable `GET` route skips the `Origin` check, resolves the store solely from `Host`, and rejects any non-`GET` method (see [Media](media.md)).

## Manage Keys, Rate Limits, and Session Cookies

### Key Kinds

| Kind | Caller | Format | Scope |
| --- | --- | --- | --- |
| Publishable | Browser storefronts | `pk_` plus 43 base64url characters | One store with allowed origins and routes |
| Secret | Server-to-server callers | `<id>.<secret>` bearer token | One store as an `api-key` actor with RBAC roles |

Staff manage both key types through `/api/keys/publishable` and `/api/keys/secret` using `keys:read` and `keys:write` permissions. Create and rotate return the full key or token once, while list and update never return stored secrets. Rotating a key revokes its previous value immediately, and an invalid origin (anything other than scheme plus host and optional port) fails with `bad_input`.

### Per-Key and Per-IP Rate Limits

Publishable requests enforce limits **per key and per IP**, with every limiter bucket scoped by tenant and store so stores sharing a client IP never collide.

| Route Type | Default or Configured Limit |
| --- | --- |
| Default publishable read | 10 requests per second per key and per IP |
| `idempotency` set to `required`, or custom `rate_limit` | That integer per second (checkout and lookup use `1`) |

Exceeding a limit returns HTTP 429 with `Retry-After`. The limiter only accepts integer `per_second` rates from `1` to `10000`, with no per-minute unit.

### Session Cookie Helper

`buildSessionCookie({ token, sameSite, secure, maxAgeSeconds })` formats a `Set-Cookie` header for the `sf_sid` cookie with `HttpOnly`, `Path=/`, `SameSite` (default `Lax`), `Secure` unless `secure` is explicitly `false` for local testing, and `Max-Age`. It refuses `SameSite=None` without `Secure` and never logs the token. See [Customers Plugin](plugins/customers.md#customer-actor-and-session-token) for the customer actor and opaque token design.

## Manage Settings, Tenants and Number Series

Staff and API-key callers manage store settings, provision tenants and stores, and define number series through HTTP routes that the `admin` command also calls.

### Settings

| Method | Path | Permission |
| --- | --- | --- |
| `GET` | `/api/settings/:owner` | `setting:read` |
| `PUT` | `/api/settings/:owner/:key` | `setting:write` |

`:owner` is `core` or a loaded plugin name. Plain settings accept an optional `tenant_id` and `store_id` (defaulting to the default store). Reads follow store, then tenant, then platform, then the manifest default. Secret settings are write-only and instance-wide: leave tenant and store out of the body. The host seals them under the master key; answers and audits name only the owner and key. Plugins cannot read secret values (`secret_not_readable`); the only reader is host `network.fetch` placeholder substitution with `{{secret.<key>}}`.

### Tenants and Stores

| Method | Path | Permission |
| --- | --- | --- |
| `GET` | `/api/tenants` | `tenant:read` |
| `POST` | `/api/tenants` | `tenant:write` |
| `POST` | `/api/tenants/:tenant_id/stores` | `tenant:write` |

Both `POST` routes require an `Idempotency-Key`. While tenancy stays at one tenant and one store, create answers `412 precondition_failed`. A later sign-up service can call the same routes with an API-key actor that holds `tenant:write` at platform scope.

### Number Series

| Method | Path | Permission |
| --- | --- | --- |
| `GET` | `/api/numbers/series` | `series:read` |
| `POST` | `/api/numbers/series` | `series:write` |

A fresh store needs its series defined before orders allocate numbers. Define `order` and `order_test` (and later `invoice`) for each store, for example:

```bash
admin series define order --prefix ORD- --pad 6 --start 1 --token-file ./token
admin series define order_test --prefix TST- --pad 6 --start 1 --token-file ./token
```

### Admin Command

`admin` is a thin client of these routes. Pass `--token-file` holding one API-key token; `--token` is refused. Optional `--url` overrides the configured public URL (or `http://<host>:<port>`). Mutating calls send a fresh `Idempotency-Key`. Secrets use `--from-file` or `--stdin` and never appear in argv or command output.

### Narrow a Role Assignment to a Region or Sales Channel

A role assignment may carry a narrowing: a JSON object of dimension names to allowed value lists, for example `{ "region": ["eu-west"], "sales_channel": ["web"] }`. Narrowing sits on top of tenant and store scope. The authorizer allows a request only when every narrowed dimension names a value that is in the allowed list. A request that names no value for a narrowed dimension is denied. An empty list is refused at assignment time. Dimension values are plain strings that the route chooses; core routes declare them through the `scope` hook. Plugin routes must declare a narrowing scope before a narrowed role can use them; none does yet, so a narrowed assignment is denied on every plugin route today. Plugin manifest routes cannot declare narrowing yet. Handlers can still ask `ctx.can(permission, { narrow })` for the same check. The superuser role cannot be narrowed. Until the admin roles screen lands, set narrowing through `rbac.actors.assign` (revoke and assign again to change it).

## Run Batches Through One Request

`POST /api/batch/:plugin/:resource` runs up to 50 create, update or delete operations for one plugin resource in one request. The caller must be authenticated and must send an `Idempotency-Key` header of at most 200 characters.

```json
{
  "atomic": false,
  "operations": [
    { "op": "create", "body": { "name": "a" } },
    { "op": "update", "id": "item_1", "body": { "name": "b" } },
    { "op": "delete", "id": "item_2" }
  ]
}
```

### Operation Shape

| `op` | Request sent | Takes |
| --- | --- | --- |
| `create` | `POST /plugins/<plugin>/<resource>` | `body`, no `id` |
| `update` | `PUT /plugins/<plugin>/<resource>/<id>` | `id` and `body` |
| `delete` | `DELETE /plugins/<plugin>/<resource>/<id>` | `id`, no `body` |

An empty list, more than 50 operations, an unknown `op` or a violated shape rule answers `bad_input`. A shape error names the operation in `details.index`.

### Each Operation Is Its Own Request

Every operation re-enters the route layer, so the target route's policy, schema check, rate limits and idempotency all apply, and each operation is authorized on its own. The batch route sends only the `Authorization`, `Cookie`, `Api-Version`, `X-Tenant-Id` and `X-Store-Id` headers of the caller. It never forwards a publishable key, so a publishable route refuses the operation.

The route has no cross-route transaction, so it supports `atomic: false` only. A request that omits `atomic` or sends `true` answers `bad_input` with `details.reason` set to `atomic_unsupported`. A resource can ship its own `batch` route that supports atomic work. Nested resources such as `customers/:id/addresses` cannot be batched here, because `plugin` and `resource` are single path segments.

### Idempotency and Answers

Repeating a request with the same key and body replays the stored answer. Operation `n` carries the derived key `<key>:<n>`, so a retry after a crash replays the operations that already finished and runs only the rest.

The answer is HTTP 200 when no operation failed and 207 when at least one failed. The body holds `results` (one item per operation with `index`, `status`, and `body` or `error`) and a `summary` with `succeeded` and `failed`. The envelope is defined in `packages/contracts/specs/api-conventions.md` (Bulk operations).
