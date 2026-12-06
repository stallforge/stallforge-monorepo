---
title: Cart plugin
section: Plugins
order: 50
---

# Cart Plugin

The built-in cart plugin manages carts, line items, addresses, shipping selection, adjustment lines, and the server-side totals snapshot. Only the server computes totals; read routes never fabricate amounts.

## Cart Fields and Routes

| Field | Notes |
| --- | --- |
| `currency` | ISO currency code for every priced line and total |
| `country`, `region` | Cart destination used to list shipping rates before addresses are stored |
| `email` | Optional trimmed lowercase email (3 to 254 characters with one `@`) |
| `customer_id` | Optional customer id; guest carts omit it |
| `shipping_address`, `billing_address` | Optional validated JSON stored after `customers.validate_address` succeeds |
| `shipping_option_id`, `shipping_provider` | Selected fulfillment option |

Staff routes (`cart:write` and `cart:read`) expose `POST /carts`, `GET /carts/:id`, `POST /carts/:id/lines`, `PUT|DELETE /carts/:id/lines/:variant_id`, `PUT /carts/:id/addresses`, and `PUT /carts/:id/shipping`. Storefront publishable routes under `/store/carts` are documented in [Public API](../api.md#public-storefront-routes-and-allowed-fields). A cart holds at most 100 lines, each with quantity up to 100000.

## Validate Addresses and Email

`PUT /carts/:id/addresses` accepts `email`, `shipping_address`, and `billing_address`. Each address passes through `customers.validate_address` and stores a normalized object with `formatted` text; invalid input fails with `bad_input` and saves nothing.

## Apply the No-Shipping Rule

Catalog variants carry `requires_shipping`. When no line requires shipping, `snapshot` skips shipping address and option validation, returns shipping `"0"` and `requires_shipping` `false`, requires `billing_address`, and sends the billing country, postal code, and region when present to the tax slot. When any line requires shipping, `snapshot` requires `shipping_address` and `shipping_option_id`, summing shippable line weights into one parcel for the fulfillment slot.

## Enforce Pricing and Quantity Rules

Adding or updating a line calls `pricing.price_lines` for that variant and quantity, failing immediately with the pricing error if no price exists or a quantity rule fails.

## Record Adjustment Lines

Other plugins manage cart adjustments exclusively through `set_adjustments`, which replaces all rows for one `source` on a cart. Each entry specifies `kind` (`discount` or `surcharge`), `label` (1 to 200 characters), and positive digit-string `amount`. `snapshot` applies adjustments after tax. Promotion rules, coupon codes, and percentage discounts are not built here.

## Compute Authoritative Totals

The `snapshot` service is the single source of cart totals. A pure totals helper sums line nets, shipping, and tax, adds surcharges, and subtracts discounts while clamping at `"0"`, and orders record that snapshot verbatim.
