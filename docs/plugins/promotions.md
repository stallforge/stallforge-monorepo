---
title: Promotions plugin
section: Plugins
order: 55
---

# Promotions Plugin

The built-in promotions plugin manages discount codes. A shopper applies a code to a cart, and promotions puts one discount rule on the cart through the cart's `set_adjustments` service (source `promotion`). The cart evaluates that rule on every snapshot, so the discount follows line changes and reduces the taxable base before tax. See [Cart Plugin](./cart.md#record-adjustment-lines).

The storefront only ever sends a code's text. The discount amount is always computed on the server from the stored rule.

## Code Types

| Type | `value` | Effect |
| --- | --- | --- |
| `percentage` | Basis points from 1 to 10000 (`"1000"` is 10%) | Takes that share of the eligible line amounts |
| `fixed` | Positive minor units with a required `currency` | Takes that amount, capped at the eligible line amounts |
| `free_shipping` | Omitted | Removes the shipping amount and leaves item prices alone |

A code may also set:

- `min_subtotal`: minor units, and it needs a `currency`. The cart gives nothing while its line total is below it.
- `currency`: a code with a currency only applies to carts in that currency.
- `label`: shown on the cart adjustment. It defaults to the code.

Codes are stored in capitals and matched without regard to case. A code is 1 to 50 letters, digits, dashes or underscores.

## Targets

With no targets, a percentage or fixed code applies to the whole cart. Targets limit it to certain products. Each target is `{ kind, target_id }`, with `kind` set to `product`, `category` or `collection`. A code takes at most 50 targets.

Category and collection membership is direct: a product in a child category does not match its parent category. Membership is resolved through the catalog's `match_products` service when the code is applied. A product added to the cart later is not discounted until the code is applied again.

A cart with no matching product is refused with `bad_input` (`reason: no_eligible_items`). Free-shipping codes take no targets. Customer-group targets are not available yet and are refused with `bad_input` (`reason: customer_group_targets_unavailable`).

## Start and End Times

Admins send `starts_local` and `ends_local` as wall-clock text such as `2027-03-14T09:30`, in the zone named by the `time_zone` setting. The setting is an IANA zone name and defaults to `UTC`. Set it to the store's zone; promotions cannot read the store's own time zone setting.

Each time is converted to a UTC instant once, when the code is saved. The stored `starts_at` and `ends_at` never move after that, so a daylight saving change cannot lengthen or shorten a window:

- The start is inclusive and the end is exclusive.
- A wall-clock time that happens twice (the fall-back hour) means the earlier instant.
- A wall-clock time that never happens (the spring-forward gap) means the first instant after the gap. In New York, `02:30` on the spring-forward day becomes `03:30` local.
- A window from midnight to midnight across spring forward lasts 23 hours.

An unknown zone in the setting fails with `not_configured`. A time that is not a real calendar time fails with `bad_input`. Applying a code outside its window fails with `conflict`, and `reason` is `not_started` or `ended`.

## Applying, Swapping and Removing

A cart holds one code at a time:

- Applying the same code again changes nothing and uses nothing.
- Applying a different code swaps them. The first code's use goes back in the same step that takes the new one.
- Discounts that other plugins add under their own sources still stack with the code.

Applying a code fails in these cases:

| Situation | Error |
| --- | --- |
| Unknown or inactive code | `not_found` (the same answer for both) |
| Outside the window | `conflict` with `not_started` or `ended` |
| Below `min_subtotal` | `bad_input` with `min_subtotal_not_met` |
| Code for another currency | `bad_input` with `currency_mismatch` |
| No more uses | `conflict` with `code_exhausted` |
| Per-customer limit on a guest cart | `bad_input` with `sign_in_required` |
| Per-customer limit already used | `conflict` with `per_customer_limit_exceeded` |

Removing the code clears the cart adjustment and gives its use back.

## Usage Limits

`usage_limit` (1 to 1000000) caps the total number of uses. `max_per_customer` (1 to 100) caps uses per signed-in customer. Both hold under concurrent requests:

- Claiming a use and lowering the remaining count happen in one all-or-nothing data batch, guarded on the count staying above zero.
- Each per-customer use takes a numbered slot under a unique key.

A use is taken when the code is applied. It goes back when the code is removed or swapped. A cart that is abandoned with a code still holds its use.

## Routes and Services

Staff routes need the `promotions:read` or `promotions:write` permission, and writes need an `Idempotency-Key`:

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/codes` | Create a code with its targets; answers 201. A taken code is `conflict` with `code_exists` |
| `GET` | `/codes` | List with `limit` (1 to 200, default 50), `cursor`, and `active` (`true` or `false`) |
| `GET` | `/codes/:id` | The code with its targets |
| `PUT` | `/codes/:id` | Change only `active`, `label`, `starts_local`, `ends_local`, `min_subtotal` or `max_per_customer` |
| `DELETE` | `/codes/:id` | Marks the code inactive and keeps it, so use history stays |

The storefront routes `POST` and `DELETE` `/store/carts/:id/promotion` need the cart's `X-Cart-Token`, which they check through the cart's `authorize_cart` service. They are listed in [Public API](../api.md#public-storefront-routes-and-allowed-fields).

Other plugins that depend on promotions can call `apply_code` with `{ cart_id, code }` and `remove_code` with `{ cart_id }`. These services skip the token check.
