---

title: Start here
section: Start
order: 1
---

# Start here

A store is the kernel plus the required plugins. Every plugin, including the ones that ship with the platform, runs on the same SDK. The kernel loads plugins, owns the HTTP surface, and keeps tenant and store scope on every data call. Plugins own their tables and reach each other only through declared services and slots.

## Boot on PostgreSQL and place a test order

Install the workspace, then point the checkout end-to-end test at a local PostgreSQL 18 instance and the built database plugin bundle:

```bash
npm ci --ignore-scripts
npm run ts6:install

export PG_TEST_URL='postgres://stallforge:stallforge_test@127.0.0.1:55432/stallforge'
export PG_PLUGIN_BUNDLE="$PWD/plugins/database-postgres/dist/database-postgres-0.1.0/index.mjs"

npm run test:e2e
```

`npm run test:e2e` boots a commerce kernel, cuts over to PostgreSQL, seeds a product, price, stock, shipping option and cart, then posts checkout with an idempotency key. The full steps live in [`packages/runtime/test/e2e/checkout.e2e.test.mjs`](../packages/runtime/test/e2e/checkout.e2e.test.mjs). That file is the source of truth for the happy path; do not copy it into docs.

You can also run only the checkout case:

```bash
node --test packages/runtime/test/e2e/checkout.e2e.test.mjs
```

## Manual payment

The built-in `payment-manual` provider authorizes without calling an external gateway. It is for test orders and local development. A token of `fail` declines and `pending` answers pending so failure and asynchronous paths can be exercised; any other token authorizes. Repeated calls with the same key have no second effect. The [Payment ledger](payment-ledger.md) guide shows how it is used beside other providers. The Razorpay API facts checked for the hosted-checkout reference provider are recorded in [Razorpay payment plugin](plugins/payment-razorpay.md).

## How plugins call each other

See [Concepts](concepts.md) for service and slot calls, attempt rows, and money helpers.

## Catalog reads

Product fields, the four defined entities, list filters and sorts, and the `price.changed` / `stock.changed` handlers are documented in [Catalog plugin](plugins/catalog.md).

## Pricing

The price table, resolution order, quantity rules and `price.changed` event are documented in [Pricing plugin](plugins/pricing.md).

Locations, the movement ledger, holds, expiry and `stock.changed` are documented in [Inventory plugin](plugins/inventory.md).

## Tax

The built-in rate table, tax classes, includes-tax prices and shipping tax class setting are documented in [Manual tax plugin](plugins/tax-manual.md).

## Shipping

Zones, flat / free-over / pickup options and the server-side threshold are documented in [Manual shipping plugin](plugins/shipping-manual.md).

## Cart

Cart lines, addresses, the no-shipping rule, quantity rules, adjustment lines and the server-side snapshot are documented in [Cart plugin](plugins/cart.md).

## Orders

How plugins declare extra states and transitions, and how `sdk.states.list` / `sdk.states.check` read the active union, are documented in [Orders](plugins/orders.md).

How checkout stays correct when webhooks repeat, clients retry and processes stop halfway, starting with the once-only `sdk.inbound.once` claim, is explained in [Checkout Under Retries, Webhooks and Crashes](checkout-races.md).

## Customers

Customer and address fields, guest checkout, built-in address validation and the customer session token model are documented in [Customers plugin](plugins/customers.md).

## Public API

Publishable routes, response allow-lists, embed and rate limits are documented in [Public API](api.md).

## Notifications

The local feed notification channel and the [Notification slot](slots/notification.md) store messages per store without external network calls.

## Slots and verification

The six core extension contracts cover [Database slot](slots/database.md), [Payment slot](slots/payment.md), [Fulfillment slot](slots/fulfillment.md), [Tax slot](slots/tax.md), [Notification slot](slots/notification.md), and [File storage slot](slots/file-storage.md). Contract suites, the slot coverage check, and the two-tenant PostgreSQL commerce verification run are documented in [Testing and verification](testing.md).

## The alpha

The platform is in an invite-only alpha. [The invite-only alpha](alpha.md) says what you can rely on and how to report a problem.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final.
