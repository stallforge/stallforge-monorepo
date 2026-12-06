---
title: Cart plugin
section: Plugins
order: 45
---

# Cart plugin

The built-in cart plugin holds the shopper cart for a store: lines, currency, destination, addresses, the selected shipping option, adjustment lines and the server-side totals snapshot. Totals are computed only on the server; routes that read a cart never invent a total.

## Cart fields

| Field | Notes |
|-------|-------|
| `currency` | ISO currency code for every priced amount |
| `country`, `region` | Cart destination used when listing shipping rates before an address is stored |
| `email` | Optional; trimmed and lower-cased; 3 to 254 characters with one at-sign |
| `customer_id` | Optional; a guest cart needs none |
| `shipping_address`, `billing_address` | Optional JSON; stored only after `customers.validate_address` succeeds |
| `shipping_option_id`, `shipping_provider` | Selected fulfillment option |

Routes: `POST /carts`, `GET /carts/:id`, `POST /carts/:id/lines`, `PUT|DELETE /carts/:id/lines/:variant_id`, `PUT /carts/:id/addresses`, `PUT /carts/:id/shipping`. Policies are `cart:write` and `cart:read`. A cart holds at most 100 lines; a line quantity is at most 100000.

## Addresses and email

`PUT /carts/:id/addresses` takes any of `email`, `shipping_address` and `billing_address`. Each address goes through the customers `validate_address` service and is stored normalized with its `formatted` text. A validation failure is `bad_input` and stores nothing from that request.

## No-shipping rule

Catalog variants carry `requires_shipping`. When no line needs shipping, the snapshot needs no shipping address and no shipping option, returns shipping `"0"` and `requires_shipping` false, and sends the billing country (and region or postal code when present) to the tax slot. A billing address is then required. When any line needs shipping, the snapshot requires a shipping address and a selected option, and asks the fulfillment slot for rates with one parcel whose weight is the sum of the shipping lines.

## Quantity rules

Every line add or quantity change calls `pricing.price_lines` for that one line. A broken quantity rule or a missing price is refused at once with the pricing error that names the variant.

## Adjustment lines

Other plugins write adjustment lines through the `set_adjustments` service only. There is no route that writes adjustments. Each call replaces every row of one `source` for the cart. An adjustment has `kind` (`discount` or `surcharge`), `label` (1 to 200 characters) and a positive digit-string `amount`. The snapshot returns the rows and applies them after tax. Promotion rules, codes and percentage discounts are not built here.

## Totals

The `snapshot` service is the one place totals are computed. A pure totals helper sums line nets, shipping and tax, then adds surcharges and subtracts discounts, never going below `"0"`. The order store keeps what the snapshot returned.
