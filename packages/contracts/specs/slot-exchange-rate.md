# Exchange rate slot contract (version 0.2.0, experimental)

An exchange-rate provider. Rates are decimal strings; the core fetches nothing from the network itself.

The slot has mode `exclusive`. Built-in default: manual rate table.
This file is generated from `slot-shapes/exchange-rate.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `getRate` | Read the rate for one currency pair. | `base: currency`, `quote: currency`, `date?: date\|null` | `base: currency`, `quote: currency`, `rate: decimal`, `as_of: date`, `source: string` | `bad_input`, `not_found` |
| `listRates` | Read every rate the plugin has for a base currency. | `base: currency` | `rates: [{"quote":"currency","rate":"decimal","as_of":"date"}]` | `bad_input`, `not_found` |

## Examples

- `getRate`: input `{"base":"EUR","quote":"EUR"}`, output `{"base":"EUR","quote":"EUR","rate":"1"}`
- `listRates`: input `{"base":"EUR"}`, output `{}`

## Rules

- A rate is a decimal string: one unit of base is worth rate units of quote; the same currency as base and quote returns 1.
- date asks for the rate on that day and, when the plugin has none, fails with not_found; without date the latest rate is returned. A pair the plugin has no rate for fails with not_found.

## Plugin cases

- `the-same-currency-is-one`: A currency against itself is 1.
- `an-unknown-pair-is-not-found`: A pair with no rate fails with not_found.
- `list-rates`: The rates of a base currency can be listed.
