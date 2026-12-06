---
title: Fulfillment slot
section: Slots
order: 50
---

# Fulfillment Slot

A shipping and fulfillment provider prices parcels to a destination, creates shipments, tracks them, and cancels shipments before dispatch. Unlike exclusive slots, `fulfillment` allows multiple active providers like the [Payment Slot](payment.md), and checkout routes each chosen option to its provider. Field tables and plugin cases live in `packages/contracts/specs/slot-fulfillment.md`.

The built-in required default is the [Manual Shipping Plugin](../plugins/shipping-manual.md), which computes shipping rates from store-scoped zones and options.

## Price Destination Rates With `listRates`

`listRates` returns available shipping rates for `order_id`, `destination` (`country`, optional `region` and `postal_code`), and `parcels` (non-negative `weight_grams` per parcel). Each returned rate holds `rate_id`, `label`, minor-unit string `amount`, `currency`, and optional `estimated_days`; failures return `bad_input`, `not_configured`, or `unavailable`.

## Create a Shipment With `createShipment`

`createShipment` creates an order shipment from `order_id`, optional `rate_id`, `destination`, and `items` (`sku` and `quantity`). Outputs include `shipment_id`, `status` (`created`, `in_transit`, `delivered`, or `canceled`), and nullable `tracking_number` and `label_url`. Providers that do not print labels immediately return `null` for `tracking_number` and `label_url`; failures return `bad_input`, `not_configured`, or `unavailable`.

## Cancel an Undispatched Shipment With `cancelShipment`

`cancelShipment` cancels a shipment by `shipment_id` and returns `{ status }` (`created`, `in_transit`, `delivered`, or `canceled`). Canceling a shipment that has already left fails with `conflict`, and an unknown shipment fails with `not_found`.

## Read Shipment Tracking With `getTracking`

`getTracking` reads tracking history by `shipment_id`, returning `status` and `events` (each with `at` timestamp, `status`, and nullable `note`), or failing with `not_found`.
