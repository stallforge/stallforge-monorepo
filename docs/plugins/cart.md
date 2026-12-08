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
| `merged_into` | Set on a guest cart once its lines move into a customer cart |
| `last_touched_at` | Refreshed by every cart write; housekeeping prunes by it |

Staff routes (`cart:write` and `cart:read`) expose `POST /carts`, `GET /carts/:id`, `POST /carts/:id/lines`, `PUT|DELETE /carts/:id/lines/:variant_id`, `PUT /carts/:id/addresses`, and `PUT /carts/:id/shipping`. Storefront publishable routes under `/store/carts` are documented in [Public API](../api.md#public-storefront-routes-and-allowed-fields). A cart holds at most 100 lines, each with quantity up to 100000.

## Validate Addresses and Email

`PUT /carts/:id/addresses` accepts `email`, `shipping_address`, and `billing_address`. Each address passes through `customers.validate_address` and stores a normalized object with `formatted` text; invalid input fails with `bad_input` and saves nothing. Sending `email: null` clears the stored email.

## Announce Cart Changes

Every successful cart write emits `cart.updated` once with `{ cart_id, change, has_email, customer_id? }`. `change` is one of `created`, `lines`, `contact`, `addresses`, `shipping`, `adjustments`, or `merged`. The payload never includes an email address. The service `get_cart_contact` returns `{ cart_id, email, customer_id, currency, line_count, last_touched_at }` so an abandoned-cart plugin can read what the event omits.

## Pass the Customer to Tax

The cart owns a small `customer_group_links` table that maps a customer id to that customer's group ids. The service `set_customer_groups` replaces the list for one customer: input `{ customer_id, group_ids }` (at most 50 ids, each 1 to 200 characters), output `{ customer_id, group_ids }` sorted and de-duplicated. An empty list removes the row. The customer-accounts plugin keeps the list current after every membership change. On `snapshot`, a cart with a `customer_id` passes `customer: { customer_id, group_ids }` to the tax slot; a guest cart omits the key.

## Apply the No-Shipping Rule

Catalog variants carry `requires_shipping`. When no line requires shipping, `snapshot` skips shipping address and option validation, returns shipping `"0"` and `requires_shipping` `false`, requires `billing_address`, and sends the billing country, postal code, and region when present to the tax slot. When any line requires shipping, `snapshot` requires `shipping_address` and `shipping_option_id`, summing shippable line weights into one parcel for the fulfillment slot.

## Enforce Pricing and Quantity Rules

Adding or updating a line calls `pricing.price_lines` for that variant and quantity, failing immediately with the pricing error if no price exists or a quantity rule fails.

## Record Adjustment Lines

Other plugins manage cart adjustments exclusively through `set_adjustments`, which replaces all rows for one `source` on a cart. Each entry specifies `kind` (`discount` or `surcharge`), `label` (1 to 200 characters), and either a positive digit-string `amount` or a `rule`.

An entry with only an `amount` is applied after tax, as before.

A discount entry may carry a `rule` instead of an amount, plus an optional `code` (1 to 50 characters, allowed only with a rule). The cart stores the rule and evaluates it on every `snapshot`, so the discount follows quantity and line changes. A rule is one of:

- `{ "type": "percentage", "bps": 1-10000 }`
- `{ "type": "fixed", "amount": "<minor units>" }`
- `{ "type": "free_shipping" }`

Percentage and fixed rules may add `product_ids` (1 to 100) to limit them to those products. Every rule may add `min_subtotal` (it gives nothing while the line gross is below that amount) and `valid_until` (it gives nothing from that instant on).

Rule-based discounts reduce the taxable base before tax. Each line's share is split by largest remainder, and the tax slot receives the line gross minus that share. Inclusive-price lines are split after the discount. Free shipping lowers the shipping amount sent to the tax slot. Rules run in order, and each one sees only what earlier rules left, so no line or shipping amount goes below zero. A rule that evaluates to zero is left out of the snapshot's `adjustments`.

The snapshot reports `discount_total` and `discount_code`. The code is taken from the first rule that evaluated above zero, otherwise it is `null`. Orders read both fields at checkout. The storefront cart view shows `discount_total` and the `adjustments` (`kind`, `label`, `amount`) but not the code. Promotion definitions and code redemption live in the promotions plugin, not here.

## Compute Authoritative Totals

The `snapshot` service is the single source of cart totals. A pure totals helper sums line nets, shipping, and tax, adds surcharges, and subtracts discounts while clamping at `"0"`, and orders record that snapshot verbatim.

## Services for Other Plugins

| Service | Input | Output |
| --- | --- | --- |
| `snapshot` | `{ cart_id }` | Full priced and taxed cart, including `discount_total` and `discount_code` |
| `subtotal` | `{ cart_id }` | `{ subtotal, currency, customer_id, requires_shipping, lines: [{ variant_id, product_id, quantity, gross }] }` with no tax or shipping |
| `set_adjustments` | `{ cart_id, source, adjustments }` | `{ cart_id, source, adjustments }` |
| `authorize_cart` | `{ cart_id, token }` | `{ cart_id, currency, customer_id }`; a wrong or missing token fails with `forbidden` |
| `merge_cart` | `{ guest_cart_id, customer_id, customer_cart_id?, guest_cart_token? }` | `{ cart_id, merged_count }` |
| `set_customer_groups` | `{ customer_id, group_ids }` | `{ customer_id, group_ids }` sorted and de-duplicated |
| `get_cart_contact` | `{ cart_id }` | `{ cart_id, email, customer_id, currency, line_count, last_touched_at }` |

`merge_cart` moves a guest cart's lines into a customer's cart when the customer signs in. While storefront carts need a token, `guest_cart_token` must be the guest's `x-cart-token` value. Merge rules:

- Each line moves in one all-or-nothing batch. The same variant adds its quantity, capped at 100000, and a new variant is inserted unless the customer cart already holds 100 lines. Lines that do not fit stay in the guest cart and are not counted.
- Without `customer_cart_id`, the service creates the customer's cart. It copies the guest's currency, country, region, email, addresses, shipping choice and token hash, so the storefront keeps the token it already holds.
- The guest cart records `merged_into`, so a second call returns the same cart with `merged_count` 0.
- The service refuses with `forbidden` a bad guest token, a guest cart that belongs to another customer, and a `customer_cart_id` owned by someone else.
- It refuses with `conflict` (`reason: currency_mismatch`) two carts in different currencies.
- Guest discount adjustments are not copied, so the storefront applies its code again on the customer cart.

## Prune Abandoned Anonymous Carts

The cart subscribes to `housekeeping.run`. On each run it deletes carts that have no `customer_id` and whose `last_touched_at` is older than the `anonymous_cart_days` setting (default 30, accepted from 1 to 3650). It filters anonymous carts in the query, removes their lines and adjustments first, then the cart, and pages of 100 until a short page, with a safety cap of 100 pages (returning `capped: true` when the cap stops the job). The run takes its clock from the event's `at` field. Running it again deletes nothing new, and a crash part way through is finished by the next run.

Carts created before this version have no `last_touched_at` and are never pruned until something writes to them. Every cart write refreshes the stamp, so an edited cart is kept.
