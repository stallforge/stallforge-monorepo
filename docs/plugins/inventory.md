---
title: Inventory plugin
section: Plugins
order: 30
---

# Inventory Plugin

The inventory plugin maintains a stock movement ledger and guarded holds so concurrent checkouts never oversell. See [Start Here](../start-here.md) to place a test order and [Catalog Plugin](./catalog.md) for how `stock.changed` keeps storefront availability current.

## Manage Stock Locations and Priority

Locations have a unique immutable `name`, integer `priority` (lowest runs first), and `active` flag. First use seeds location `main` at priority `0`, and levels and reservations reference location names directly. Manage locations via `PUT /locations` and `GET /locations`.

During a hold, each line claims stock from the highest-priority active location able to fulfill the full quantity without splitting across locations. If no location covers a line, the hold fails with `conflict` naming `variant_id` and changes nothing.

## Record Levels and Movement Ledger Rows

`PUT /levels` sets available stock by writing a guarded `adjust` delta plus a `movements` entry (`reason` `set`) rather than overwriting directly (`not_found` for unknown locations). `GET /levels` and `GET /movements` list up to 100 rows by `variant_id`:

| Reason | When Written | Typical Delta |
| --- | --- | --- |
| `set` | Staff updates a level | Delta to reach target |
| `reserve` | Hold succeeds | Negative quantity |
| `release` | Hold releases or expires | Positive quantity |
| `commit` | Hold commits after placement | `0` |

## Configure Backorders and Unmanaged Variants

- Setting `manage_inventory` to `false` on any level for a variant skips stock checks and reservations for that variant.
- Setting `allow_backorder` to `true` lets a hold drop below zero at the highest-priority backorder-enabled location when no location has stock, flagging the reservation row with `backorder`.
- A single hold accepts at most 16 distinct variants because of the 50-operation `data.batch` cap (`bad_input` above 16).

## Reserve, Extend, Commit, and Expire Holds

Exposed services are `reserve`, `release`, `commit`, `extend_hold`, and `sweep_expired`.

`reserve` accepts `attempt_id`, `lines`, optional `kind` (`checkout` or `pending`, defaulting to `checkout`), optional `hold_seconds` (overriding settings for service callers), and optional `now` ISO timestamps. Hold durations use two store settings:

| Setting | Default | Used When |
| --- | --- | --- |
| `hold_checkout_seconds` | `900` | `kind` is `checkout` |
| `hold_pending_seconds` | `259200` | `kind` is `pending` |

Reservations enforce uniqueness on `(attempt_id, variant_id)`, so repeating `reserve` with the same `attempt_id` returns the existing hold. `release` and `commit` are idempotent, whereas committing an already released hold fails with `conflict` (`reason` `hold_released`). `extend_hold` lengthens active holds idempotently per kind without shortening existing expiries.

## Expire Stale Holds Automatically

The `expire-holds` job runs every 60 seconds, releasing up to 100 `held` rows whose `expires_at` is in the past through the guarded release path. Tests can drive the same behavior using `sweep_expired` with an explicit `now` timestamp.

## Emit Stock Change Events

Every successful stock change emits `stock.changed` with `{ variant_id, available }` carrying the total available across locations so [Catalog Plugin](./catalog.md) can update `products.available`. Failed holds emit nothing.
