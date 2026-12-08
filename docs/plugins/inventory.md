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
| `return`, `cancel`, `restock` | `restock` service adds units once per `ref` | Positive quantity |

## Warn on Low Stock

Operators set a per-variant threshold with `PUT /thresholds` (`variant_id`, `low_stock_threshold` as an integer of 0 or more, or `null` to clear). `GET /thresholds?variant_id=` returns the stored row. The plugin sums `available` across every location for that variant. When the total falls from above the threshold to at or below it, the plugin emits `stock.low` once with `{ variant_id, available, threshold }`. The alert re-arms only after the total rises above the threshold again. Setting a threshold while the variant is already at or below it emits nothing and starts in the low state.

## Configure Backorders and Unmanaged Variants

- Setting `manage_inventory` to `false` on any level for a variant skips stock checks and reservations for that variant.
- Setting `allow_backorder` to `true` lets a hold drop below zero at the highest-priority backorder-enabled location when no location has stock, flagging the reservation row with `backorder`.
- A single hold accepts at most 16 distinct variants because of the 50-operation `data.batch` cap (`bad_input` above 16).

## Choose Locations With a Strategy Plugin

Install one plugin that claims the exclusive [Allocation Strategy](../slots/allocation-strategy.md) slot to decide which location serves each managed line. With no strategy plugin loaded, inventory keeps the built-in default (lowest priority number with enough stock, whole lines only). The inventory plugin declares the `slots:call` capability so it can ask the slot; it does not claim the slot itself. A faulty strategy fails the hold with `unavailable` and changes nothing; disable the plugin to return to the default. The guarded adjust still prevents overselling under concurrency.

## Reserve, Extend, Commit, and Expire Holds

Exposed services are `reserve`, `release`, `commit`, `extend_hold`, `sweep_expired`, and `restock`.

`reserve` accepts `attempt_id`, `lines`, optional `kind` (`checkout` or `pending`, defaulting to `checkout`), optional `hold_seconds` (overriding settings for service callers), and optional `now` ISO timestamps. Hold durations use two store settings:

| Setting | Default | Used When |
| --- | --- | --- |
| `hold_checkout_seconds` | `900` | `kind` is `checkout` |
| `hold_pending_seconds` | `259200` | `kind` is `pending` |

Reservations enforce uniqueness on `(attempt_id, variant_id)`, so repeating `reserve` with the same `attempt_id` returns the existing hold. `release` and `commit` are idempotent, whereas committing an already released hold fails with `conflict` (`reason` `hold_released`). `extend_hold` lengthens active holds idempotently per kind without shortening existing expiries.

## Expire Stale Holds Automatically

The `expire-holds` job runs every 60 seconds, releasing up to 100 `held` rows whose `expires_at` is in the past through the guarded release path. Tests can drive the same behavior using `sweep_expired` with an explicit `now` timestamp.

## Return Stock With restock

Other plugins call the `restock` service to add units back to a location once per idempotency reference (`ref`). Callers must declare the `inventory` dependency and the `plugins:call` capability in their manifest.

| Direction | Field | Type and Constraints |
| --- | --- | --- |
| Input | `variant_id` | Non-empty string, up to 200 characters |
| Input | `location_id` | Non-empty string naming a location, up to 200 characters |
| Input | `quantity` | Integer from `1` to `1000000000` |
| Input | `ref` | Non-empty idempotency key stored in `restock_refs`, up to 200 characters |
| Input | `reason` | Optional string: `return` (default), `cancel`, or `restock` |
| Output | `restocked` | Boolean (`true` when added or replayed, `false` when unmanaged) |
| Output | `replayed` | Boolean (`true` when `ref` already ran) |
| Output | `reason` | Optional string (`not_managed` when `manage_inventory` is `false`) |

Each first call inserts `ref` into `restock_refs`, adds `quantity` to `levels.available`, and writes one `movements` row with positive `delta`, `reason` (`return`, `cancel`, or `restock`), and the same `ref` inside one batch. A repeat call with the same `ref` changes nothing and answers `{ restocked: true, replayed: true }`. The first call announces the new variant total through `stock.changed`; a replay announces nothing.

If the level at `location_id` sets `manage_inventory` to `false`, `restock` writes no `restock_refs`, `movements`, or level rows and returns `{ restocked: false, replayed: false, reason: 'not_managed' }`. Unknown `location_id` values and variants with no level at `location_id` fail with `not_found`. Invalid input fields fail with `bad_input` and never consume `ref`.

## Emit Stock Change Events

Every successful stock change emits `stock.changed` with `{ variant_id, available }` carrying the total available across locations so [Catalog Plugin](./catalog.md) can update `products.available`. Failed holds emit nothing.
