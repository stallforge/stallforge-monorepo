---

title: Inventory plugin
section: Plugins
order: 30
---

# Inventory plugin

The inventory plugin is a stock ledger. Every change to available units appends a movement row with a reason and a reference. Holds never oversell: each claim is a guarded adjust inside one batch. See [Start here](../start-here.md) for a placed test order, and the [catalog plugin](./catalog.md) for how `stock.changed` keeps list availability current.

## Locations and priority

Locations have a `name` (unique, never renamed), an integer `priority` (lowest first) and an `active` flag. Activation seeds one location named `main` at priority 0. Level and reservation rows store that name in `location_id`, not a host row id.

`PUT /locations` creates or updates a location. `GET /locations` lists them.

When a hold runs, each line picks the first active location in priority order that can cover the whole quantity alone. A line is never split across locations. If no single location can cover a line, the call fails `conflict` naming the `variant_id` and changes nothing.

## Levels and the movement ledger

`PUT /levels` sets stock for a variant at a location by writing the difference as a guarded adjust plus one movement with reason `set`. It never overwrites the available column. Unknown locations are `not_found`.

`GET /levels` and `GET /movements` list by `variant_id` (indexed), capped at 100 rows.

| Reason    | When it is written                                      | Typical delta      |
| --------- | ------------------------------------------------------- | ------------------ |
| `set`     | Admin sets a level                                      | Difference to target |
| `reserve` | A hold succeeds                                         | Negative quantity  |
| `release` | A hold is released or expires                           | Positive quantity  |
| `commit`  | A hold is committed (stock already deducted at reserve) | `0`                |

## Backorder and unmanaged variants

- `manage_inventory: false` on any level for a variant skips that variant entirely during a hold.
- `allow_backorder: true` lets a hold go below zero at the highest-priority location that allows it, only when no location has enough stock. The reservation row is marked `backorder`.
- A hold takes at most 16 distinct variants (batch limit of 50 operations). More is `bad_input`.

## Holds, settings and replay

Services: `reserve`, `release`, `commit`, `sweep_expired`.

`reserve` takes `attempt_id`, `lines`, optional `kind` (`checkout` or `pending`, default `checkout`), optional `hold_seconds` (service callers only; wins over settings) and optional `now` (ISO, for tests). Hold length defaults:

| Setting                 | Default | Used when              |
| ----------------------- | ------- | ---------------------- |
| `hold_checkout_seconds` | 900     | `kind` is `checkout`   |
| `hold_pending_seconds`  | 259200  | `kind` is `pending`    |

Reservations are unique on (`attempt_id`, `variant_id`). A second `reserve` with the same attempt id returns the stored hold. `release` and `commit` are idempotent: a second call returns the same result and does not restore or move stock twice. Committing a released hold fails `conflict` with `reason: hold_released`.

## Expiry job

Job id `expire-holds` runs every 60 seconds. It releases held rows where `expires_at` is before now (indexed filter), at most 100 rows per run, through the same guarded release path. The service `sweep_expired` accepts an optional `now` for tests; the job path uses the clock only.

## Events

Every successful change to available emits `stock.changed` with `{ variant_id, available }` where `available` is the new total across locations. Failed holds emit nothing. The catalog listens and updates product availability.
