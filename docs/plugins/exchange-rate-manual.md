---
title: Manual exchange rate plugin
section: Plugins
order: 42
---

# Manual Exchange Rate Plugin

The built-in exchange-rate provider fills the exclusive `exchange-rate` slot with an admin-managed, optionally dated rate table. Field tables and plugin cases live in `packages/contracts/specs/slot-exchange-rate.md`.

## Store Dated Rates as Decimal Strings

Each row stores a `base` currency, a `quote` currency, a decimal-string `rate` (at most 12 whole and 12 fractional digits, strictly above zero), and an `as_of` UTC calendar day. One row exists per `(base, quote, as_of)` triple. Rates are strings, never JSON numbers. The same currency on both sides of a read returns rate `"1"` without a stored row. The plugin never invents an inverse or a triangulated cross rate.

## Manage Rates Through Admin Routes

`PUT /rates`, `GET /rates`, and `DELETE /rates/:id` manage the table under `exchange-rates:write` and `exchange-rates:read`. Put answers `201` on create and `200` on update of the same pair and day. List returns newest `as_of` first, filters by `base` and `quote`, and paginates with `limit` (1 to 200) and `cursor`. Every put and delete writes an audit entry (`exchange_rates.put` or `exchange_rates.delete`).

## Read Rates Through the Slot

`getRate` without a date returns the latest row on or before today (UTC calendar day). A rate dated in the future stays invisible until its day. `getRate` with a `date` returns only a row stored for exactly that day. A pair with no matching row fails `not_found`. `listRates` returns one entry per quote (latest on or before today), sorted by quote, or an empty list when the base has no rows.

## Validate Writes and Error Codes

Put refuses a JSON number rate, zero, a negative, a non-decimal string, a thirteenth whole or fractional digit (`bad_input`), an unknown ISO currency (`unknown_currency`), a same-currency pair, an invalid calendar day, and unknown body keys (`bad_input`). Slot reads that use an unknown currency shape still fail `not_found` for AAA to BBB so the slot suite stays honest.

## Rates Never Change Prices or Totals

The core fetches no rates from the network. Checkout and carts never call this plugin. A variant sells only in currencies that carry an explicit price in the pricing table. A stored exchange rate changes no price and no order total.
