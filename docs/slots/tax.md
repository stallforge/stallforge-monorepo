---
title: Tax slot
section: Slots
order: 30
---

# Tax Slot

One tax provider serves each store, computing line and shipping tax in integer minor units and recording placed orders. Field tables and plugin cases live in `packages/contracts/specs/slot-tax.md`, and the built-in provider is the [Manual Tax Plugin](../plugins/tax-manual.md).

## Compute Line and Shipping Tax With `calculate`

`calculate` takes currency, ship-to address (`country`, optional ISO 3166-2 `region`, optional `postal_code`), lines, optional shipping amount, and an optional `customer` object (`customer_id`, `group_ids`) present only for customer carts. Providers with no rule for a customer or group ignore the key. It returns per-line tax (with optional jurisdiction and rounding), shipping tax, and total tax. Possible errors are `bad_input`, `not_configured`, and `unavailable`.

## Record Placed Order Tax With `record`

`record` informs the provider that an order with a computed tax total was placed, taking order id, currency, and total tax, and returning whether the record was accepted or failing with `bad_input` or `unavailable`.
