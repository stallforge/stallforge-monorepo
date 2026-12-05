# Money and tax calculation (version 0.1.0)

**Status: provisional.** The golden vectors in `vectors/money-vectors.json` came from the earlier experiment folder. This repository's tests reproduce them with the reference function and with an independent Python implementation (the results are to be recorded in the build summary), and the only spot-check so far was made by the implementing tool itself on 2026-12-02. No human has checked a vector. A human spot-check of the vectors is a gate that must be passed and recorded before any money code is released as 1.0. Until then a rule may change, and a change must change the vectors with a recorded reason.

This spec tests arithmetic and rounding only. It says nothing about the tax law of any country. Tax in the core is a manual rate table that the admin edits.

## 1. Wire format

- An amount is a string of decimal digits that counts integer minor units, written without leading zeros (`"0"`, `"1999"`). It is never a JSON number. Largest value on the wire: `9223372036854775807`. The wire schema pattern accepts no larger value, and `assertWireAmount` refuses one with the error code `amount_out_of_range`. Negative amounts are not part of version 0.
- A currency is an ISO 4217 code of three capital letters. The exponent (decimals) comes from a lookup table: 0 for JPY and KRW, 2 for USD, EUR, GBP and CHF, 3 for KWD, BHD and OMR, plus the other currencies listed in `src/money/reference.mjs`. A currency that is not in the table is refused with `unknown_currency`; adding one is a normal change with a test.
- A tax rate and a percentage discount are integer basis points (825 means 8.25%). Decimal-string rates are not part of version 0 and need an RFC.
- A quantity is a non-negative JSON integer. Counts and sequences are the only values that may be JSON numbers.
- A cart names its rounding mode: `half_up` (default) or `half_even`.

## 2. Rounding

Rounding happens per line only. The order tax is the sum of the line taxes and the grand total is the sum of the line totals. The rounding of a non-negative fraction n over d to an integer: `half_up` rounds an exact half up; `half_even` rounds an exact half to the even integer. Examples: half_up gives 164.9175 as 165, 10.5 as 11, 0.5 as 1; half_even gives 10.5 as 10, 9.5 as 10, 2.5 as 2, 3.5 as 4, and 164.9175 still as 165.

## 3. Line amounts

- The line subtotal is the unit price times the quantity.
- A percentage discount on a line is the rounded product of the line subtotal and the basis points over 10,000, never more than the subtotal.
- A fixed order discount D is spread over the targeted lines (by default all item lines, never shipping) in proportion to their subtotals by largest remainder: each line first gets the floor of D times its subtotal over the targeted total S; the leftover units go one each to the lines with the largest exact remainders (compared as integers); ties go to the lower line index; D is capped at S. If S is zero every share is zero. Example: D of 100 over three lines of 1,000 gives 34, 33 and 33.
- Shipping is a line of kind `shipping` with its own rate. Free shipping sets that line's discount to its subtotal and is valid only on a shipping line.
- If a line meets more than one kind of discount the amounts add and the sum is capped at the subtotal.
- The taxable amount of a line is the subtotal minus its discount.

## 4. Tax

- A cart is tax-inclusive exactly when its inclusive policy is not null; null means tax-exclusive.
- Tax-exclusive: tax is the rounded product of the taxable amount and the rate over 10,000; the line total is taxable plus tax.
- Tax-inclusive, policy `keep_gross`: prices are gross; tax is the rounded value of taxable times the destination rate over (10,000 plus the rate); the line total equals the taxable gross; the origin rate is ignored. A cart is inclusive only when it names a policy, so a plain inclusive cart with no origin rate names `keep_gross`.
- Tax-inclusive, policy `keep_net`: the origin tax is the rounded value of taxable times the origin rate over (10,000 plus the origin rate); the net is taxable minus the origin tax; the tax is the rounded value of the net times the destination rate over 10,000; the line total is the net plus that tax. The line's taxable stays the subtotal minus the discount. A null origin rate means the destination rate.
- `rate_bp` is the destination rate. `origin_rate_bp` is read only by `keep_net`.

## 5. Refunds

A refund event is a map from line id to the quantity refunded in that event. The cumulative quantity may never exceed the line quantity. After cumulative refunded quantity R of Q, the cumulative refunded total is the rounded value of the line total times R over Q, and the cumulative refunded tax is the rounded value of the line tax times R over Q. Each event pays the difference to the previous cumulative values, so the events sum exactly to the line total and tax. Example: a line total of 3,248 over quantity 3 pays 1,083, then 1,082, then 1,083. A line with quantity 0 has a total of 0: it can only be refunded with quantity 0, which pays 0, and any larger quantity exceeds the line quantity.

## 6. Invariants every implementation must keep

- The grand total equals the sum of the line totals and the tax total equals the sum of the line taxes.
- A line discount never exceeds its subtotal.
- The shares of a fixed order discount sum to the smaller of D and S.
- Refund events over all of a line's quantity sum to the line total and the line tax.
- No amount is ever held in a floating-point number.

## 7. Files

- `vectors/money-vectors.json`: the golden vectors (inputs, hand-worked steps and expected values). `vectors/SHA256SUMS` holds its hash. Do not edit a vector to make code pass.
- `vectors/reference_decimal.py`: a second implementation that shares no code with the reference function.
- `src/money/reference.mjs`: the reference function.
- `schemas/money.schema.json`: the wire format of amounts, currency, basis points and the cart input.

## 8. Not in version 0

Decimal-string rates, negative amounts and credit notes, currency conversion, compound or stacked tax, rounding at order level, and the tax law of any country. Each needs an RFC.
