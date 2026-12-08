---
title: Starter storefront
section: Guides
order: 80
---

# Starter Storefront

## What the Starter Is

The starter is a Next.js template in `templates/storefront-starter`. It lives outside the core runtime, so you can copy it, restyle it or replace it. It reads and writes the store only through the typed [API Reference](api-reference.md) client, and it keeps the cart token and the customer session in httpOnly cookies that browser scripts never read.

## Run It

1. Copy the folder to a new location and install its dependencies.
2. Copy `.env.example` to `.env.local` and set the variables in the next section.
3. Run `npm run dev` while you work, or `npm run build` and `npm start` for the production build.

## Configuration

| Variable | Meaning | Example |
| --- | --- | --- |
| `STORE_API_URL` | Base URL of the Stallforge server | `https://shop-api.example.test` |
| `STORE_PUBLISHABLE_KEY` | Publishable key for this storefront | `pk_example` |
| `STORE_SITE_URL` | Exact origin the storefront is served from | `https://shop.example.test` |
| `STORE_NAME` | Store name in the header and titles | `Example Store` |
| `STORE_TAGLINE` | One line under the name | `Things for the kitchen` |
| `STORE_CURRENCY` | Currency code the cart uses | `INR` |
| `STORE_PAYMENT_PROVIDER` | Payment adapter the checkout uses | `manual` |

The key must list `STORE_SITE_URL` as an allowed origin, character for character. A key with no route list allows every storefront route. See [Public API](api.md) for how origins and routes are checked.

## Payment

The checkout picks a payment adapter by provider name. The manual provider approves the order without calling anyone. A provider that loads a script or a frame declares its origins through the payment origins route, and the starter adds those origins to the content policy on the checkout page only. Every other page keeps the strict policy. The route and its answer are in the [API Reference](api-reference.md).

## Consent at Checkout

The checkout asks for agreement to the terms and privacy policy when the store sets a policy version. The version, the two links and the optional email marketing choice are settings of the [Orders](plugins/orders.md) plugin. A production store with no policy version set refuses to place orders, so the shopper never agrees to a policy that does not exist.

## Accounts

The starter serves the pages the [Customer Accounts](plugins/customer-accounts.md) plugin links to: `/account/verify-email` and `/account/reset-password`. Set the plugin's `storefront_base_url` to your site origin and leave the two link paths at their defaults, or change both sides together. The link pages show one button and spend the token only when the visitor presses it.

## Accessibility Checks

The browser test builds the starter, starts a seeded server on PostgreSQL, and runs axe-core against every page in the light and dark themes. It also checks reflow at 320 pixels, the pages with scripts off, keyboard focus, and the content policy. The target-size rule is on, and a control case proves the setup can fail.

To run it yourself, start PostgreSQL, set `PG_TEST_URL` to a database on your machine and `PG_PLUGIN_BUNDLE` to the built database plugin, then run these commands:

```bash
npx playwright install chromium
npm run test:a11y -w @stallforge/storefront-starter
```

## What the API Does Not Offer Yet

- A list of payment providers, so you name the provider in `STORE_PAYMENT_PROVIDER`.
- Stock counts per variant. The product answer says whether a variant is available.
- An order cancel route and a deletion status route, so the account pages offer neither.
- Image sizes in the public product answer, so the starter sets sizes in CSS.
- Items and addresses in the public order answer, so the confirmation page shows the order number, the states and the totals.
