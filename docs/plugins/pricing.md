---

title: Pricing plugin
section: Plugins
order: 20
---

# Pricing plugin

The pricing plugin owns the price table and variant quantity rules. Cart and checkout price every line through the `price_lines` service. Amounts are digit strings of minor units. See the [catalog plugin](./catalog.md) for how `price.changed` keeps list filters and sorts current.

## Price table

Each row is one price for a variant and currency. Columns:

| Column           | Meaning                                                                 |
| ---------------- | ----------------------------------------------------------------------- |
| `variant_id`     | Catalog variant                                                         |
| `currency`       | ISO currency code                                                       |
| `amount`         | Minor-unit digit string                                                 |
| `includes_tax`   | When true the listed amount already includes tax (cart keep-gross math) |
| `market`         | Empty means any market; otherwise that market only                      |
| `customer_group` | Empty means any group; otherwise that group only                        |
| `starts_at`      | Inclusive start of the validity window                                  |
| `ends_at`        | Exclusive end, or null for open-ended                                   |
| `min_quantity`   | Lowest line quantity that may use this row (tier floor)                 |

The unique key is `variant_id`, `currency`, `market`, `customer_group`, `min_quantity` and `starts_at`. A base price, a tier, a sale window, a market price and a group price for one variant and currency can coexist. `PUT /prices` upserts on that key (updates `amount`, `ends_at` and `includes_tax`); a raw insert of a duplicate key is refused as `conflict`.

Stored markers (because a unique key skips nulls and `timestamp_iso` rejects an empty string):

- `market` and `customer_group` store `""` for "any"
- an open `starts_at` stores `1970-01-01T00:00:00.000Z`
- `ends_at` stays null for "no end" and is not part of the key

`PUT /prices` and `GET /prices` convert those markers to null for callers. `PUT /prices` validates amounts with `parseMinor`, refuses a window where `ends_at` is not after `starts_at`, and refuses `min_quantity` below 1.

## Resolution order

`price_lines` is a service, not a route. Optional `market`, `customer_group` and `now` come only from a trusted plugin caller — never from a shopper-facing route body. The resolver is pure: rows are filtered for the variant and currency first, then the best match wins.

A row is a candidate when:

- `market` is empty or equals the caller's market
- `customer_group` is empty or equals the caller's group
- the window contains `now` (`starts_at` at or before `now`; `ends_at` null or after `now`)
- `min_quantity` is at most the line quantity

Among candidates, precedence is:

1. a matching customer group row
2. a matching market row
3. the highest `min_quantity`
4. the latest `starts_at`
5. the lowest id

No candidate is `not_found` naming the variant and currency. A row is never partly applied.

## Quantity rules

`PUT /quantity-rules/:variant_id` stores `min`, optional `max`, and `increment` (default 1). `min` and `increment` are at least 1; `max` is null or at least `min`.

A quantity is valid when:

- `quantity >= min`
- `quantity <= max` when max is set
- `(quantity - min) % increment === 0`

With no rule row, only a positive integer is required. `price_lines` checks every line before any price lookup. A broken line fails `bad_input` naming `variant_id` and the rule (`below_min`, `above_max`, or `not_increment`).

## Events

Every price write and delete emits `price.changed` with `variant_id` and `currency` only (no amounts). The catalog plugin listens and refreshes denormalized product price bounds used by list filters and sorts.
