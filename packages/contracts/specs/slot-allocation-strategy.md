# Allocation strategy slot contract (version 0.2.0, experimental)

A stock allocation strategy. Given order lines and stock locations it chooses a location for each line. It has no side effects.

The slot has mode `exclusive`. Built-in default: priority order of stock locations.
This file is generated from `slot-shapes/allocation-strategy.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `allocate` | Choose a location for each line. | `order_id: id`, `lines: [{"line_id":"id","sku":"string","quantity":"int:1"}]`, `locations: [{"location_id":"id","priority":"int:0","available":"obj"}]` | `allocations: [{"line_id":"id","location_id":"id\|null","quantity":"int:0"}]`, `unfulfilled: ["id"]` | `bad_input` |

## Examples

- `allocate`: input `{"order_id":"o1","lines":[{"line_id":"l1","sku":"A","quantity":2}],"locations":[{"location_id":"w1","priority":0,"available":{"A":5}}]}`, output `{"allocations":[{"line_id":"l1","location_id":"w1","quantity":2}],"unfulfilled":[]}`

## Rules

- available maps a sku to the units in stock at that location. A line is allocated to a location only when that location has enough stock for the whole line; a line no location can serve gets location_id null and quantity 0, and its line_id is listed in unfulfilled.
- The default strategy takes the location with the lowest priority number that has enough stock and does not split a line; other strategies may choose differently but follow the rule above. allocate has no side effects and does not reserve stock.

## Plugin cases

- `a-line-with-stock-gets-the-location`: One location with enough stock serves the line.
- `a-line-without-stock-is-unfulfilled`: A line no location can serve is reported.
