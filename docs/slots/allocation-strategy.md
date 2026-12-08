---
title: Allocation strategy slot
section: Slots
order: 70
---

# Allocation Strategy Slot

Exactly one strategy plugin can claim this exclusive slot (no scope). It proposes which stock location serves each managed hold line. The inventory plugin still writes stock through guarded adjusts, so a strategy cannot oversell. Field tables live in `packages/contracts/specs/slot-allocation-strategy.md`.

## Choose Locations With `allocate`

`allocate` takes an order id (the hold attempt id), lines (`line_id`, `sku`, `quantity`), and active locations (`location_id`, `priority`, `available` map of sku to units). It returns one allocation per line (`line_id`, `location_id` or null, `quantity`) plus an `unfulfilled` list of line ids that received a null location. The handler has no side effects and does not reserve stock.

## How Inventory Fills the Input

The inventory plugin sends only managed variants (any level with `manage_inventory` false drops that variant) and only active locations. Both `line_id` and `sku` carry the variant id. `location_id` is the location name. Available counts are never negative.

## Built-In Default When No Plugin Claims the Slot

When nobody claims the slot, inventory uses its built-in default: the lowest priority number with enough stock for the whole line, ties broken by location id, never splitting a line. A line the default leaves unserved still follows the existing backorder rule.

## What Inventory Checks in the Answer

Inventory refuses an unknown location, a partial quantity, a missing or duplicated line, a location short of stock, or an `unfulfilled` list that disagrees with null allocations. A bad answer fails the hold with `unavailable` and reason `allocation_strategy_invalid`. A strategy that throws fails with reason `allocation_strategy_failed`. Disable the strategy plugin to return to the default. The strategy only proposes; the guarded stock write still decides under concurrency.

## Write a Strategy Plugin

Claim `{ "slot": "allocation-strategy", "mode": "exclusive" }` in the manifest, export an `allocate` handler, and exercise it with the slot suite. Do not claim the slot from the inventory plugin itself.
