---
title: Pricing plugin
section: Plugins
order: 20
---

# Pricing Plugin

The pricing plugin manages the price table and variant quantity rules. Cart and checkout price every line through `price_lines` using minor-unit digit strings. See [Catalog Plugin](./catalog.md) for how `price.changed` refreshes catalog price filters and sorts.

## Manage the Price Table

Each row represents one price for a variant and currency:

| Column | Meaning |
| --- | --- |
| `variant_id` | Catalog variant id |
| `currency` | ISO currency code |
| `amount` | Minor-unit digit string |
| `includes_tax` | When `true`, `amount` already includes tax for keep-gross math |
| `market` | Empty for any market, or a specific market code |
| `customer_group` | Empty for any customer group, or a specific group |
| `starts_at` | Inclusive validity start timestamp |
| `ends_at` | Exclusive validity end timestamp, or `null` when open-ended |
| `min_quantity` | Minimum line quantity eligible for this tier |

Uniqueness covers `(variant_id, currency, market, customer_group, min_quantity, starts_at)` so base prices, quantity tiers, sale windows, markets, and customer groups coexist cleanly. `PUT /prices` upserts on that key (`amount`, `ends_at`, and `includes_tax`). Because unique keys skip nulls and `timestamp_iso` rejects empty strings, stored rows represent "any" market or group as `""` and open `starts_at` as `1970-01-01T00:00:00.000Z`, converting them back to `null` on `PUT /prices` and `GET /prices`. `PUT /prices` validates `amount` with `parseMinor`, requires `ends_at` after `starts_at`, and requires `min_quantity` of at least 1. `DELETE /prices/:id` removes a price row.

## Price Resolution Precedence

`price_lines` is a service (never a public HTTP route), accepting optional `market`, `customer_group`, and `now` only from trusted plugin callers rather than shopper inputs. Candidate rows must match `market` (or empty), `customer_group` (or empty), the active time window (`starts_at <= now < ends_at` when `ends_at` is non-null), and `min_quantity <= quantity`. Candidates rank in this strict order:

1. Matching `customer_group` row
2. Matching `market` row
3. Highest `min_quantity`
4. Latest `starts_at`
5. Lowest `id`

If no row matches, the call fails with `not_found` naming `variant_id` and `currency`.

## Configure Quantity Rules

`PUT /quantity-rules/:variant_id` stores `min`, optional `max` (`null` or at least `min`), and `increment` (default `1`), while `GET /quantity-rules/:variant_id` reads the rule. A line quantity is valid when `quantity >= min`, `quantity <= max` (when set), and `(quantity - min) % increment === 0`. Without a rule, any positive integer is valid. `price_lines` validates every line before looking up prices, failing broken lines with `bad_input` naming `variant_id` and the failed rule (`below_min`, `above_max`, or `not_increment`).

## Emit Price Change Events

Every price write or delete emits `price.changed` with `{ variant_id, currency }` (never amounts), triggering catalog updates to `product_prices`.
