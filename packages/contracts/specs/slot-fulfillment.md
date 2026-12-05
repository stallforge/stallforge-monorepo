# Fulfillment slot contract (version 0.2.0, experimental)

A shipping and fulfillment provider. Several can be active at once; the host asks each for rates and creates shipments with the chosen one.

The slot has mode `multi`. Built-in default: manual provider with shipping zones.
This file is generated from `slot-shapes/fulfillment.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `listRates` | List the ways to ship parcels to a destination. | `order_id: id`, `destination: {"country":"string","region?":"string\|null","postal_code?":"string\|null"}`, `parcels: [{"weight_grams":"int:0"}]` | `rates: [{"rate_id":"id","label":"string","amount":"minor","currency":"currency","estimated_days?":"int:0\|null"}]` | `bad_input`, `not_configured`, `unavailable` |
| `createShipment` | Create a shipment for an order. | `order_id: id`, `rate_id?: id\|null`, `destination: {"country":"string","region?":"string\|null","postal_code?":"string\|null"}`, `items: [{"sku":"string","quantity":"int:1"}]` | `shipment_id: id`, `status: enum:created,in_transit,delivered,canceled`, `tracking_number: string\|null`, `label_url: string\|null` | `bad_input`, `not_configured`, `unavailable` |
| `cancelShipment` | Cancel a shipment that has not left. | `shipment_id: id` | `status: enum:created,in_transit,delivered,canceled` | `not_found`, `conflict` |
| `getTracking` | Read the tracking history of a shipment. | `shipment_id: id` | `status: enum:created,in_transit,delivered,canceled`, `events: [{"at":"time","status":"string","note":"string\|null"}]` | `not_found` |

## Examples

- `listRates`: input `{"order_id":"o1","destination":{"country":"US"},"parcels":[{"weight_grams":500}]}`, output `{}`
- `createShipment`: input `{"order_id":"o1","destination":{"country":"US"},"items":[{"sku":"A","quantity":1}]}`, output `{}`
- `cancelShipment`: input `{"shipment_id":"sh1"}`, output `{"status":"canceled"}`
- `getTracking`: input `{"shipment_id":"sh1"}`, output `{"status":"created","events":[{"at":"2026-01-01T00:00:00Z","status":"created","note":null}]}`

## Rules

- listRates returns the ways to ship the parcels to the destination, each priced in integer minor units; plugin cases use the destination country US and one parcel of 500 grams.
- createShipment returns the shipment even when the carrier prints no label yet; tracking_number and label_url are then null.
- cancelShipment on a shipment that already left fails with conflict; on an unknown shipment it fails with not_found.

## Plugin cases

- `ship-track-and-cancel`: A shipment is created, tracked and canceled before it leaves.
- `list-rates`: Rates come back for a plain destination.
- `unknown-shipment-is-not-found`: Tracking or canceling an unknown shipment fails with not_found.
