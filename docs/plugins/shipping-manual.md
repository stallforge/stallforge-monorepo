---
title: Manual shipping plugin
section: Plugins
order: 55
---

# Manual Shipping Plugin

The built-in fulfillment provider prices shipping from admin-managed zones covering ISO 3166-1 alpha-2 countries and optional regions, with `flat`, `free_over`, and `pickup` option types. See [Fulfillment Slot](../slots/fulfillment.md) for the slot handlers and `packages/contracts/specs/slot-fulfillment.md` for field tables and cases.

## Manage Zones and Matching Priority

A destination matches an active zone when its country appears in `countries` and `regions` is empty (whole country) or includes the destination region. Region-specific zones outrank country-wide zones, with ties broken by lowest zone id, and a single winning zone supplies all rates (empty list if none matches).

Manage zones with `PUT /zones`, `GET /zones`, and `DELETE /zones/:id` (removing the zone and its options in one batch) under `shipping:write` and `shipping:read`. Storefront country codes come from cached `GET /plugins/shipping-manual/store/regions` as described in [Caching](../caching.md#regions-list-active-shipping-countries).

## Configure Option Types

Every option defines `label`, `currency`, optional `estimated_days`, `tax_class` (default `standard`), and `sort` order:

| Type | Required Fields | Priced Amount |
| --- | --- | --- |
| `flat` | `amount` | Listed amount |
| `free_over` | `amount`, `threshold` | `"0"` when the cart subtotal meets `threshold` in the same currency, otherwise `amount` |
| `pickup` | `location_id` | Always `"0"` |

Manage options with `PUT /options`, `GET /options`, and `DELETE /options/:id`. Invalid countries, non-minor-unit amounts, or `threshold` on a non-`free_over` option fail with `bad_input`.

## Evaluate Free-Over Thresholds on the Server

Because the fulfillment slot shape carries no subtotal parameter, the plugin looks up the cart subtotal through `cart.subtotal` using `order_id` as the cart id rather than trusting any client input. Missing carts skip the threshold fallback, and options whose currency differs from the cart's currency are omitted.

## Scope of Pickup Locations and Option Tax Classes

Pickup `location_id` and option `tax_class` stay within this plugin; shipping tax calculation uses the `shipping_tax_class` setting documented in [Manual Tax Plugin](tax-manual.md).

## Cart Selection Validation

Setting a cart option rejects unoffered options with `bad_input`, and cart snapshot calculation re-checks the chosen `rate_id` against a fresh `listRates` call, failing with `not_found` if it is no longer offered.
