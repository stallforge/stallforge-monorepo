---
title: Fulfillment records plugin
section: Plugins
order: 65
---

# Fulfillment Records Plugin

The built-in fulfillment records plugin stores partial fulfillments, operator cancel and refund actions, append-only internal notes, and a derived order timeline. It reads and updates orders only through the orders plugin services and never reads another plugin's tables.

## Fulfill An Order In Parts

`POST /orders/:order_id/fulfillments` (`fulfillments:write`, Idempotency-Key required) creates a pending fulfillment for one to twenty order lines. Quantity is guarded with an atomic adjust on a per-line counter so concurrent creates cannot ship more than the ordered quantity. Optional fields: `location_id`, `shipping_method`, `carrier`, `tracking_number`, `tracking_url` (must start with `https://`), `provider_data`.

`GET /orders/:order_id/fulfillments` (`fulfillments:read`) lists fulfillments newest first and includes a lines summary of ordered and fulfilled quantity.

Emits `order.fulfillment_created` with `{ order_id, fulfillment_id }`.

## Cancel And Refund An Order

Fulfillment lifecycle routes (`fulfillments:write`):

| Route | Effect |
| --- | --- |
| `POST /orders/:order_id/fulfillments/:fulfillment_id/ship` | Pending to shipped; syncs the order fulfillment state; emits `order.shipped` |
| `POST /orders/:order_id/fulfillments/:fulfillment_id/deliver` | Shipped to delivered; may set the order to delivered; emits `order.delivered` |
| `POST /orders/:order_id/fulfillments/:fulfillment_id/cancel` | Pending only; returns line quantities to counters; emits `order.fulfillment_canceled` |

Operator order actions:

| Route | Policy | Notes |
| --- | --- | --- |
| `POST /orders/:order_id/cancel` | `order-actions:cancel` | Calls orders `cancel_order`; holds block new fulfillments; restocks through orders |
| `POST /orders/:order_id/refunds` | `refunds:write` | Amount is a digit string; calls orders `refund_order`; Idempotency-Key required |
| `GET /orders/:order_id/refunds` | `refunds:read` | Newest first |

Emits `order.canceled` and `order.refunded` with ids only. Audit entries hold ids, amounts, and field names — never free text, addresses, or note bodies.

## Edit Order Contact Details

`PATCH /orders/:order_id/contact` (`order-actions:edit_contact`) forwards `email`, `ship_to`, and `billing_address` to orders `update_order_contact`. Active fulfillments refuse the edit locally. Emits `order.contact_updated` with `{ order_id }`.

## Add Internal Notes

`POST /orders/:order_id/notes` (`order-notes:write`, Idempotency-Key required) appends a note. `GET /orders/:order_id/notes` (`order-notes:read`) lists newest first. There is no edit or delete route; erasure redacts the body.

## Read The Order Timeline

`GET /orders/:order_id/timeline` (`fulfillments:read`) rebuilds a feed from the orders change ledger plus this plugin's fulfillments, refunds, and notes. Query: `limit` (default 50, max 100), `before` cursor. Housekeeping `contact_index` rows never appear. There is no write path for the timeline.

## Anonymize Records On Erasure

On `privacy.erasure_requested`, this plugin lists the customer's orders through orders `list_by_customer` and, when the event carries `email_hash`, guest orders through `list_by_email_hash`, then redacts its own notes (body `[redacted]`, `redacted: true`), refund reasons (`null`), and fulfillment `provider_data` / `tracking_url` (`null`). Carrier and tracking number stay. Completion emits `privacy.erasure_completed` with `{ request_id, plugin: "fulfillment-records" }`. The pass is idempotent; errors propagate so the outbox can retry.

## Known Limits

- Creating a fulfillment does not move the order fulfillment state; shipping and delivering do.
- Cancel restocks committed lines and releases held reservations through the orders service; a refund never returns stock.
- This plugin does not recompute tax.
- Guest orders never linked to a customer id are out of reach for event-driven erasure.
- Staff actor identity falls back to the string `staff` until the runtime forwards the staff actor on plugin routes.
