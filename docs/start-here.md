---
title: Start here
section: Start
order: 1
---

# Start Here

A store combines the kernel and the required core plugins. You build every extension on the same SDK, while the kernel loads plugins, owns the HTTP layer, and enforces tenant and store scope on every data call.

## Boot on PostgreSQL and Place a Test Order

Install workspace dependencies, build the PostgreSQL database plugin bundle if `plugins/database-postgres/dist/` does not exist yet, and run the end-to-end checkout suite against PostgreSQL 18:

```bash
npm ci --ignore-scripts
npm run ts6:install
npm run build -w @stallforge/database-postgres

export PG_TEST_URL='postgres://stallforge:stallforge_test@127.0.0.1:55432/stallforge'
export PG_PLUGIN_BUNDLE="$PWD/plugins/database-postgres/dist/database-postgres-0.1.0/index.mjs"

npm run test:e2e
```

`npm run test:e2e` boots a commerce kernel, cuts over to PostgreSQL, seeds a product, price, stock, shipping option, and cart, and posts checkout with an idempotency key. The full steps live in `packages/runtime/test/e2e/checkout.e2e.test.mjs`, which serves as the source of truth for the happy path.

Run only the checkout test case with Node directly:

```bash
node --test packages/runtime/test/e2e/checkout.e2e.test.mjs
```

## Test Payments Locally

The built-in `payment-manual` provider authorizes without calling an external gateway so you can test orders locally. See [Payment Ledger](payment-ledger.md#manual-provider-tokens) for the test tokens that simulate declines and pending payments, and see [Razorpay Payment Plugin](plugins/payment-razorpay.md) or [Writing a Payment Plugin](payment-plugin-guide.md) for a real payment gateway.

## Understand the Architecture and Core Plugins

Read [Concepts](concepts.md) for plugin table ownership, service and slot calls, idempotency, and minor-unit money math. Then explore each core domain:

- [Catalog Plugin](plugins/catalog.md) documents products, variants, categories, collections, tags, product types, list filters, and `price.changed` or `stock.changed` subscriptions.
- [Pricing Plugin](plugins/pricing.md) documents the price table, precedence order, quantity rules, and `price.changed` events.
- [Inventory Plugin](plugins/inventory.md) documents locations, the movement ledger, stock holds, expiry, and `stock.changed` events.
- [Manual Tax Plugin](plugins/tax-manual.md) documents rate tables, tax classes, tax-inclusive prices, and `shipping_tax_class`.
- [Manual Shipping Plugin](plugins/shipping-manual.md) documents zones, flat, free-over, and pickup options, and cart threshold lookups.
- [Local File Storage](plugins/file-local.md) and [Media](media.md) document streaming uploads, content sniffing, and embed file serving.
- [Cart Plugin](plugins/cart.md) documents lines, addresses, the no-shipping rule, adjustment lines, and the server-side snapshot.
- [Orders](plugins/orders.md) and [Checkout Under Retries, Webhooks and Crashes](checkout-races.md) document order state machines, draft conversion, payment ledgers, automatic undo, reconciliation, and `sdk.inbound.once`.
- [Customers Plugin](plugins/customers.md) documents customer fields, guest checkout, address validation, and customer session tokens.
- [Public API](api.md) and [Caching](caching.md) document publishable routes, allow-lists, embed routes, rate limits, and response caching.

## Host the Admin

Serve the built admin from the runtime under `/admin`, or host the static files elsewhere and point them at the public API. See [Hosting the Admin](admin-hosting.md) for the two modes, the content security policy, and the `ADMIN_SERVE` / `ADMIN_DIR` settings.

## Explore Slots, Verification, and Releases

The six core extension contracts cover [Database Slot](slots/database.md), [Payment Slot](slots/payment.md), [Fulfillment Slot](slots/fulfillment.md), [Tax Slot](slots/tax.md), [Notification Slot](slots/notification.md), and [File Storage Slot](slots/file-storage.md). See [Testing and Verification](testing.md) for contract suites, slot coverage checks, and two-tenant isolation verification, [Releasing Packages](releasing.md) for npm publishing, and [The Invite-Only Alpha](alpha.md) for alpha status and issue reporting.
