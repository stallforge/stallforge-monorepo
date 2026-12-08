# Tax slot contract (version 0.4.0, experimental)

A tax provider, one per store. It computes tax for lines in integer minor units and records placed orders.

The slot has mode `exclusive` and is scoped per store. Built-in default: manual rate table.
This file is generated from `slot-shapes/tax.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `calculate` | Compute the tax of each line and of shipping. | `currency: currency`, `ship_to: {"country":"string","region?":"string\|null","postal_code?":"string\|null"}`, `lines: [{"line_id":"id","amount":"minor","tax_class?":"string\|null","quantity":"int:1"}]`, `shipping?: minor`, `customer?: {"customer_id":"id","group_ids":["id"]}` | `lines: [{"line_id":"id","tax":"minor","rate_bps":"int:0:100000","name":"string","jurisdiction?":"string\|null","rounding?":"enum:half_up,half_even,down"}]`, `shipping_tax: minor`, `total_tax: minor` | `bad_input`, `not_configured`, `unavailable` |
| `record` | Tell the provider that an order with this tax was placed. | `order_id: id`, `currency: currency`, `total_tax: minor` | `recorded: bool` | `bad_input`, `unavailable` |

## Examples

- `calculate`: input `{"currency":"USD","ship_to":{"country":"ZZ"},"lines":[{"line_id":"l1","amount":"1000","quantity":1}]}`, output `{"lines":[{"line_id":"l1","tax":"0","rate_bps":0}],"shipping_tax":"0","total_tax":"0"}`
- `record`: input `{"order_id":"o1","currency":"USD","total_tax":"0"}`, output `{"recorded":true}`

## Rules

- amount is the line total before tax in integer minor units. The plugin returns one entry per input line in the same order, and total_tax equals the sum of the line taxes plus shipping_tax.
- A destination the plugin has no rule for returns zero tax with rate_bps 0 for every line; the plugin never fails because it has no rule.
- Rates are integer basis points; rounding happens per line and never produces a negative tax.
- `ship_to.region` is an ISO 3166-2 subdivision code when present. Optional `postal_code` narrows the destination further.
- Optional `jurisdiction` names the taxing authority for the line. Optional `rounding` is one of `half_up`, `half_even` or `down`.
- `customer` is present only when the cart belongs to a customer. `group_ids` lists the ids of the groups the customer belongs to and may be empty. A provider that has no rule for a customer or a group taxes as it would an anonymous buyer.

## Plugin cases

- `no-rule-means-zero-tax`: An unknown destination is taxed at zero and the order can be recorded.
- `line-names-jurisdiction-and-rounding`: A calculated line can name its jurisdiction and rounding mode.
- `customer-context-is-accepted`: A calculate call may carry the customer and group ids; providers without a rule still return zero tax.
