# Invite-only alpha

The alpha is an early, invite-only build of the platform for 5 to 10 named developers. It exists so a few outside developers can try the checkout and the plugin SDK and tell the maintainer what breaks. Expect rough edges and changes without notice.

## Who can join

The maintainer invites each developer. The developers are listed by GitHub handle in [ALPHA-DEVELOPERS.md](ALPHA-DEVELOPERS.md). There is no sign-up form and no waiting list. The alpha opens to the public at the registry and plugin directory milestone.

## What works

- A shopper completes a checkout through the HTTP API on PostgreSQL, with the server computing every total. See [Start here](docs/start-here.md).
- Core plugins on the same SDK that community plugins use:
  - [Catalog](docs/plugins/catalog.md), [Pricing](docs/plugins/pricing.md) and [Inventory](docs/plugins/inventory.md)
  - [Manual tax](docs/plugins/tax-manual.md) and [Manual shipping](docs/plugins/shipping-manual.md)
  - [Cart](docs/plugins/cart.md), [Orders](docs/plugins/orders.md) and [Customers](docs/plugins/customers.md)
  - [Local file storage](docs/plugins/file-local.md) for product images, and a local feed provider for the [notification slot](docs/slots/notification.md)
- Payment through the built-in manual provider, and the [Razorpay reference plugin](docs/plugins/payment-razorpay.md) in test mode. The [payment plugin guide](docs/payment-plugin-guide.md) shows how to write another provider.
- Safe retries and crash recovery for checkout: an idempotency key gives one order and one charge, and reconciliation settles paid carts that never became orders. See [Checkout under retries, webhooks and crashes](docs/checkout-races.md).
- A public storefront API with publishable keys and an origin allow-list that denies by default. See [Public API](docs/api.md).
- Contract suites for the six alpha slots and a two-tenant run. See [Testing and verification](docs/testing.md).

## What is not built

- Customer sign-in routes. Only the customer actor type and session token model exist.
- Email sending. The only notification provider writes to a local feed.
- Admin screens and a storefront starter.
- The signed plugin registry and one-click install.
- Discounts, outbound webhooks, translations, privacy tooling and bulk APIs.
- An OpenAPI document. The HTTP API is described by hand in the docs.
- A live Razorpay run in this repository's checks. The Razorpay plugin is proven against a recorded fake, and the live test-mode run is a step the maintainer runs with their own test credentials.
- Published npm packages and a hosted documentation site. Neither is released yet.

## How to report

- A bug, a plugin SDK problem or a documentation problem: open an issue with one of the forms in the issue chooser. Each form asks for the version, the steps and the result you expected.
- A security vulnerability: do not open an issue. Follow [SECURITY.md](SECURITY.md) and report it privately.

## What the maintainer expects from alpha developers

- Report what you find, with the steps to reproduce it.
- Never post a secret, key, token or real customer data in an issue, a pull request or a screenshot. Use obviously fake test data.
- Report a vulnerability only through the private channel in [SECURITY.md](SECURITY.md).
- Treat the alpha as unfinished: do not run it with real money or real customers.
