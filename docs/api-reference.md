---
title: API reference
section: API
order: 11
---

# API reference

Generated from the storefront OpenAPI document. Do not edit this page by hand.

Document version: 0.1.0.

## Account

### `GET /plugins/customer-accounts/customers/me`

Read the signed-in customer

Operation id: `getMe`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 401 | Unauthenticated |
| 403 | Forbidden |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/me' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `PATCH /plugins/customer-accounts/customers/me`

Update the signed-in customer profile

Operation id: `updateMe`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 401 | Unauthenticated |
| 403 | Forbidden |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/me' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `GET /plugins/customer-accounts/customers/me/addresses`

List saved addresses

Operation id: `listAddresses`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 401 | Unauthenticated |
| 403 | Forbidden |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/me/addresses' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `POST /plugins/customer-accounts/customers/me/addresses`

Create a saved address

Operation id: `createAddress`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 201 | OK |
| 400 | Bad input |
| 401 | Unauthenticated |
| 403 | Forbidden |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/me/addresses' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `DELETE /plugins/customer-accounts/customers/me/addresses/{id}`

Delete a saved address

Operation id: `deleteAddress`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | `string` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 401 | Unauthenticated |
| 403 | Forbidden |
| 404 | Not found |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/me/addresses/{id}' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `PATCH /plugins/customer-accounts/customers/me/addresses/{id}`

Update a saved address

Operation id: `updateAddress`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | `string` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 401 | Unauthenticated |
| 403 | Forbidden |
| 404 | Not found |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/me/addresses/{id}' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `POST /plugins/customer-accounts/customers/me/claim-guest-orders`

Claim guest orders that match the customer email

Operation id: `claimGuestOrders`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 401 | Unauthenticated |
| 403 | Forbidden |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/me/claim-guest-orders' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `POST /plugins/customer-accounts/customers/me/deletion-request`

Request account deletion

Operation id: `requestDeletion`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `Idempotency-Key` | header | yes | `string` |

| Status | Description |
| --- | --- |
| 202 | OK |
| 400 | Bad input |
| 401 | Unauthenticated |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/me/deletion-request' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `POST /plugins/customer-accounts/customers/me/export-data`

Export customer data

Operation id: `exportMyData`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `Idempotency-Key` | header | yes | `string` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 401 | Unauthenticated |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/me/export-data' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `GET /plugins/customer-accounts/customers/me/orders`

List orders for the signed-in customer

Operation id: `listMyOrders`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `limit` | query | no | `number` |
| `cursor` | query | no | `string` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 401 | Unauthenticated |
| 403 | Forbidden |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/me/orders?limit=1&cursor=example' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `GET /plugins/customer-accounts/customers/me/orders/{id}`

Get one order for the signed-in customer

Operation id: `getMyOrder`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | `string` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 401 | Unauthenticated |
| 403 | Forbidden |
| 404 | Not found |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/me/orders/{id}' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `POST /plugins/customer-accounts/customers/register`

Register a customer account

Operation id: `registerCustomer`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 202 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/register' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `POST /plugins/customer-accounts/customers/request-email-verification`

Request a verification mail for the signed-in customer

Operation id: `requestEmailVerification`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 202 | OK |
| 400 | Bad input |
| 401 | Unauthenticated |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/request-email-verification' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `POST /plugins/customer-accounts/customers/request-password-reset`

Request a password reset mail

Operation id: `requestPasswordReset`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 202 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/request-password-reset' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `POST /plugins/customer-accounts/customers/reset-password`

Reset a password with a mailed token

Operation id: `resetPassword`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/reset-password' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `POST /plugins/customer-accounts/customers/sign-in`

Sign in and receive a customer session cookie

Operation id: `signIn`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `X-Cart-Token` | header | no | `string` |

| Status | Description |
| --- | --- |
| 200 | Signed in |
| 400 | Bad input |
| 401 | Invalid credentials |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/sign-in' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `POST /plugins/customer-accounts/customers/sign-out`

Sign out and clear the session cookie

Operation id: `signOut`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 200 | Signed out |
| 400 | Bad input |
| 401 | Unauthenticated |
| 403 | Forbidden |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/sign-out' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `POST /plugins/customer-accounts/customers/verify-email`

Verify an email with a mailed token

Operation id: `verifyEmail`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/customer-accounts/customers/verify-email' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

## Cart

### `POST /plugins/cart/store/carts`

Create a guest cart

Operation id: `createCart`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 201 | Cart created |
| 400 | Bad input |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/cart/store/carts' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `GET /plugins/cart/store/carts/{id}`

Get a cart by id

Operation id: `getCart`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | `string` |
| `X-Cart-Token` | header | yes | `string` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 404 | Not found |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/cart/store/carts/{id}' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `PUT /plugins/cart/store/carts/{id}/addresses`

Set cart email and addresses

Operation id: `setCartAddresses`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | `string` |
| `X-Cart-Token` | header | yes | `string` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 404 | Not found |
| 409 | Conflict |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/cart/store/carts/{id}/addresses' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `DELETE /plugins/cart/store/carts/{id}/lines/{variant_id}`

Remove a cart line

Operation id: `removeCartLine`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | `string` |
| `variant_id` | path | yes | `string` |
| `X-Cart-Token` | header | yes | `string` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 404 | Not found |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/cart/store/carts/{id}/lines/{variant_id}' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `PUT /plugins/cart/store/carts/{id}/lines/{variant_id}`

Set a cart line quantity

Operation id: `setCartLine`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | `string` |
| `variant_id` | path | yes | `string` |
| `X-Cart-Token` | header | yes | `string` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 404 | Not found |
| 409 | Conflict |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/cart/store/carts/{id}/lines/{variant_id}' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `PUT /plugins/cart/store/carts/{id}/shipping`

Choose a shipping option

Operation id: `setCartShippingOption`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | `string` |
| `X-Cart-Token` | header | yes | `string` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 404 | Not found |
| 409 | Conflict |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/cart/store/carts/{id}/shipping' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `GET /plugins/cart/store/carts/{id}/shipping-options`

List shipping options for a cart

Operation id: `listShippingOptions`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | `string` |
| `X-Cart-Token` | header | yes | `string` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 404 | Not found |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/cart/store/carts/{id}/shipping-options' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

## Catalog

### `GET /plugins/catalog/store/catalog/search`

Search published products

Operation id: `searchProducts`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `q` | query | yes | `string` |
| `limit` | query | no | `number` |
| `cursor` | query | no | `string` |
| `currency` | query | no | `Currency` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/catalog/store/catalog/search?q=example&limit=1&cursor=example&currency=example' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `GET /plugins/catalog/store/categories`

List categories

Operation id: `listCategories`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/catalog/store/categories' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `GET /plugins/catalog/store/collections`

List collections

Operation id: `listCollections`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/catalog/store/collections' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `GET /plugins/catalog/store/collections/by-handle/{handle}`

Get a collection by handle

Operation id: `getCollectionByHandle`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `handle` | path | yes | `string` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 301 | Handle moved |
| 400 | Bad input |
| 403 | Forbidden |
| 404 | Not found |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/catalog/store/collections/by-handle/{handle}' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `GET /plugins/catalog/store/products`

List published storefront products

Operation id: `listProducts`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `category` | query | no | `string` |
| `collection` | query | no | `string` |
| `tag` | query | no | `string` |
| `available` | query | no | `"true" | "false"` |
| `price_min` | query | no | `MinorUnits` |
| `price_max` | query | no | `MinorUnits` |
| `currency` | query | no | `Currency` |
| `sort` | query | no | `"newest" | "title" | "price_asc" | "price_desc"` |
| `limit` | query | no | `number` |
| `cursor` | query | no | `string` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/catalog/store/products?category=example&collection=example&tag=example&available=true&price_min=example&price_max=example&currency=example&sort=newest&limit=1&cursor=example' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `GET /plugins/catalog/store/products/by-handle/{handle}`

Get a published product by handle

Operation id: `getProductByHandle`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `handle` | path | yes | `string` |
| `currency` | query | no | `Currency` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 301 | Handle moved |
| 400 | Bad input |
| 403 | Forbidden |
| 404 | Not found |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/catalog/store/products/by-handle/{handle}?currency=example' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `GET /plugins/catalog/store/products/{id}`

Get one published product by id

Operation id: `getProduct`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | `string` |
| `currency` | query | no | `Currency` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 404 | Not found |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/catalog/store/products/{id}?currency=example' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

## Checkout

### `POST /plugins/orders/store/checkout`

Place an order in one call

Operation id: `checkout`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `Idempotency-Key` | header | yes | `string` |

| Status | Description |
| --- | --- |
| 201 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 404 | Not found |
| 409 | Conflict |
| 429 | Rate limited |
| 503 | Unavailable |

```bash
curl -sS 'https://shop-api.example.test/plugins/orders/store/checkout' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `POST /plugins/orders/store/checkout/complete`

Complete a checkout attempt

Operation id: `completeCheckout`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `Idempotency-Key` | header | yes | `string` |

| Status | Description |
| --- | --- |
| 201 | OK |
| 202 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 404 | Not found |
| 409 | Conflict |
| 429 | Rate limited |
| 503 | Unavailable |

```bash
curl -sS 'https://shop-api.example.test/plugins/orders/store/checkout/complete' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `GET /plugins/orders/store/checkout/policy`

Read the storefront checkout policy

Operation id: `getCheckoutPolicy`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/orders/store/checkout/policy' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `POST /plugins/orders/store/checkout/start`

Start a checkout attempt

Operation id: `startCheckout`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `Idempotency-Key` | header | yes | `string` |

| Status | Description |
| --- | --- |
| 201 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 404 | Not found |
| 409 | Conflict |
| 429 | Rate limited |
| 503 | Unavailable |

```bash
curl -sS 'https://shop-api.example.test/plugins/orders/store/checkout/start' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `POST /plugins/orders/store/lookup`

Look up a guest order by number and email

Operation id: `lookupOrder`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 404 | Not found |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/orders/store/lookup' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

## Platform

### `GET /store/payment-origins`

List payment origins for storefront CSP

Operation id: `getPaymentOrigins`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/store/payment-origins' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

## Promotions

### `DELETE /plugins/promotions/store/carts/{id}/promotion`

Remove the promotion code from a cart

Operation id: `removePromotion`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | `string` |
| `X-Cart-Token` | header | yes | `string` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 404 | Not found |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/promotions/store/carts/{id}/promotion' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

### `POST /plugins/promotions/store/carts/{id}/promotion`

Apply a promotion code to a cart

Operation id: `applyPromotion`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | `string` |
| `X-Cart-Token` | header | yes | `string` |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 404 | Not found |
| 409 | Conflict |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/promotions/store/carts/{id}/promotion' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

## Shipping

### `GET /plugins/shipping-manual/store/regions`

List ship-to regions from active zones

Operation id: `listRegions`.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| _(none)_ | | | |

| Status | Description |
| --- | --- |
| 200 | OK |
| 400 | Bad input |
| 403 | Forbidden |
| 429 | Rate limited |

```bash
curl -sS 'https://shop-api.example.test/plugins/shipping-manual/store/regions' \
  -H 'X-Publishable-Key: example' \
  -H 'Origin: https://shop.example.test'
```

