---
layout: home
title: Home
hero:
  name: Stallforge
  text: A headless commerce kernel you extend with plugins
  tagline: A store works on install. Required core plugins and community plugins share one SDK; everything that can vary is a slot.
  actions:
    - theme: brand
      text: Start Here
      link: /start-here
    - theme: alt
      text: Concepts
      link: /concepts
features:
  - title: About the Name
    details: Stallforge is a placeholder product name until the owner confirms it is final. There is no domain; the project is open source.
---

## Explore the Documentation

Start with the core guides and extension contracts below:

- [Start Here](start-here.md) covers installation, booting PostgreSQL 18, and placing a test order.
- [Build an Admin Client](admin-integration.md) shows how to find the server, sign in, read navigation and settings forms, and write your own client with `fetch`; a test replays every example.
- [Concepts](concepts.md) explains plugin table isolation, service and slot composition, scoping, and minor-unit money.
- [The Invite-Only Alpha](alpha.md) describes alpha scope, eligibility checks, and vulnerability reporting.
- [Media](media.md) covers streaming image uploads, content sniffing, and embed serving.
- [Checkout Under Retries, Webhooks and Crashes](checkout-races.md) explains two-phase checkout attempts, automatic undo, reconciliation, and `sdk.inbound.once`.
- [Payment Ledger](payment-ledger.md) documents split tenders, ledger invariants, and manual payment tokens.
- [Writing a Payment Plugin](payment-plugin-guide.md) walks through the payment slot contract using Razorpay as the worked example.
- [Plugin Registry](registry.md) explains the signed index, trust chain, and root key rotation.
- [Secure Deployment](secure-deployment.md) covers hiding the origin, trusted proxy ranges, outbound proxy settings, and the doctor deployment rows.
- [Testing and Verification](testing.md) explains contract slot suites, two-tenant isolation verification, and repository gates.
- [Releasing Packages](releasing.md) documents Changesets, tarball checks, workflow linting, and npm trusted publishing.
- [Starter Storefront](storefront.md) covers the Next.js template, its settings, payment and consent, the account pages, and the accessibility checks.
- [Public API](api.md) documents publishable keys, exact Origin checks, rate limits, and storefront endpoints.
- [API Reference](api-reference.md) lists every storefront operation, generated from the OpenAPI document that the typed client also uses.
- [Caching](caching.md) documents response caching, cache keys, TTL rules, and invalidation events.

Browse the built-in plugins and slot contracts:

- Plugins cover [Catalog](plugins/catalog.md), [Pricing](plugins/pricing.md), [Inventory](plugins/inventory.md), [Orders](plugins/orders.md), [Cart](plugins/cart.md), [Promotions](plugins/promotions.md), [Customers](plugins/customers.md), [Customer Accounts](plugins/customer-accounts.md), [Privacy Retention](plugins/privacy-retention.md), [Fulfillment Records](plugins/fulfillment-records.md), [Invoicing](plugins/invoicing.md), [Returns](plugins/returns.md), [Notification Templates](plugins/notification-templates.md), [Email Resend](plugins/email-resend.md), [Manual Tax](plugins/tax-manual.md), [Manual Shipping](plugins/shipping-manual.md), [Manual Exchange Rates](plugins/exchange-rate-manual.md), [Translations](plugins/translations.md), [Local File Storage](plugins/file-local.md), [Media](plugins/media.md), [Razorpay Payment](plugins/payment-razorpay.md), [Outbound Webhooks](plugins/outbound-webhooks.md), and [Admin Extensions](plugins/admin-extensions.md).
- Slots cover [Payment](slots/payment.md), [File Storage](slots/file-storage.md), [Tax](slots/tax.md), [Notification](slots/notification.md), [Fulfillment](slots/fulfillment.md), [Database](slots/database.md), and [Allocation Strategy](slots/allocation-strategy.md).
