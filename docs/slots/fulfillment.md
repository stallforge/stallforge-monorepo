---
title: Fulfillment slot
section: Slots
order: 50
---

# Fulfillment slot

A shipping and fulfillment provider prices parcels to a destination, creates shipments, tracks them, and cancels shipments before dispatch. Unlike exclusive slots, `fulfillment` has mode `multi`: several fulfillment providers can be active at once, just like the [Payment slot](payment.md), and checkout routes each chosen option to its provider. Field tables and plugin cases live in `packages/contracts/specs/slot-fulfillment.md`.

The built-in required default is the [Manual shipping plugin](../plugins/shipping-manual.md), which computes shipping rates from store-scoped zones and options.

## listRates

Returns available shipping rates for an order destination and parcel list. Input is `order_id`, `destination` (`country`, optional `region` and `postal_code`), and `parcels` (non-negative `weight_grams` per parcel). Output is `rates`, each with `rate_id`, `label`, `amount` (integer minor units as a string), `currency`, and optional `estimated_days`. Errors: `bad_input`, `not_configured`, `unavailable`.

## createShipment

Creates a shipment for an order. Input is `order_id`, optional `rate_id`, `destination`, and `items` (`sku` and `quantity`). Output is `shipment_id`, `status` (`created`, `in_transit`, `delivered`, or `canceled`), and nullable `tracking_number` and `label_url`. Providers that do not print labels immediately return the shipment with `null` for `tracking_number` and `label_url`. Errors: `bad_input`, `not_configured`, `unavailable`.

## cancelShipment

Cancels a shipment that has not left yet. Input is `shipment_id`. Output is `{ status }` (`created`, `in_transit`, `delivered`, or `canceled`). Canceling a shipment that has already left fails with `conflict`; an unknown shipment fails with `not_found`. Errors: `not_found`, `conflict`.

## getTracking

Reads the tracking history of a shipment. Input is `shipment_id`. Output is `status` and `events` (each with `at` timestamp, `status`, and nullable `note`). Errors: `not_found`.
