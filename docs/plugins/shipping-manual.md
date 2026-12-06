---
title: Manual shipping plugin
section: Plugins
order: 50
---

# Manual shipping plugin

The built-in fulfillment provider prices shipping from admin-edited zones. Each zone covers a list of countries (ISO 3166-1 alpha-2) and an optional list of regions. Options belong to a zone and are one of three types: flat rate, free above a subtotal threshold, or local pickup at a stock location. Field tables and plugin cases live in the generated [fulfillment slot contract](../../packages/contracts/specs/slot-fulfillment.md).

## Zones

A destination matches a zone when its country is listed and the zone's region list is empty (whole country) or includes the destination region. When several zones match, a region-specific zone beats a country-only zone; ties go to the lowest id. Exactly one zone supplies rates. A destination that no zone covers gets an empty rate list.

Admin routes: `PUT|GET /zones`, `DELETE /zones/:id` (deletes the zone and its options in one batch). Policies are `shipping:write` and `shipping:read`.

## Option types

Every option has a label, currency, optional `estimated_days`, a `tax_class` (default `standard`), and a `sort` order.

| Type | Required fields | Priced amount |
|------|-----------------|---------------|
| `flat` | `amount` | the listed amount |
| `free_over` | `amount`, `threshold` | `"0"` when the cart subtotal meets the threshold in the same currency; otherwise the listed amount |
| `pickup` | `location_id` | always `"0"` |

Admin routes: `PUT|GET /options`, `DELETE /options/:id`. Invalid country codes, a negative amount, or a threshold on a non-`free_over` option are refused as `bad_input`.

## Free-over threshold

The fulfillment contract has no subtotal, tax class or pickup field, and it is not versioned for those. The threshold reads the cart subtotal through the cart plugin's `subtotal` service, using the contract's `order_id` as the cart id. The client never sends a subtotal. When the cart id does not resolve, the threshold does not apply and options show their normal amount. Options in a currency other than the cart's are omitted when the cart currency is known.

## Pickup and tax class

The pickup location and the option tax class stay inside this plugin. The tax plugin's shipping tax class setting (see [Manual tax plugin](tax-manual.md)) is separate: that setting taxes the shipping amount for the order; per-option tax classes here are not read by the tax provider.

## Cart selection

The cart stores a chosen option id. On snapshot it matches that id against a fresh `listRates` result for the cart destination; an option that is no longer listed is `not_found`. Selecting an option that is not offered for the destination is `bad_input`.
