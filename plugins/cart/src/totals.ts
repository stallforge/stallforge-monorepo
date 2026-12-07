import { parseMinor } from '#sdk/money';

export type AdjustmentInput = {
  kind: 'discount' | 'surcharge';
  amount: string;
  label?: string;
  source?: string;
};

export type TotalsInput = {
  lines: Array<{ amount: string }>;
  shipping: string;
  tax: string;
  adjustments: AdjustmentInput[];
};

export type TotalsResult = {
  subtotal: string;
  shipping_total: string;
  tax_total: string;
  discount_total: string;
  surcharge_total: string;
  total: string;
};

/**
 * Pure cart totals from digit-string minor units. Amount-only adjustments apply after tax.
 * Rule-based discounts reduce the taxable base before tax, and their evaluated amounts
 * arrive here as discount adjustments.
 */
export function totals(input: TotalsInput): TotalsResult {
  let subtotal = 0n;
  for (const [index, line] of input.lines.entries()) {
    subtotal += parseMinor(line.amount, `lines[${index}].amount`);
  }
  const shippingTotal = parseMinor(input.shipping, 'shipping');
  const taxTotal = parseMinor(input.tax, 'tax');
  let discountTotal = 0n;
  let surchargeTotal = 0n;
  for (const [index, row] of input.adjustments.entries()) {
    const amount = parseMinor(row.amount, `adjustments[${index}].amount`);
    if (amount <= 0n) {
      throw Object.assign(new Error(`adjustments[${index}].amount must be a positive digit string`), {
        code: 'bad_input',
      });
    }
    if (row.kind === 'discount') discountTotal += amount;
    else if (row.kind === 'surcharge') surchargeTotal += amount;
    else {
      throw Object.assign(new Error(`adjustments[${index}].kind must be discount or surcharge`), {
        code: 'bad_input',
      });
    }
  }
  const raw = subtotal + shippingTotal + taxTotal + surchargeTotal - discountTotal;
  const total = raw < 0n ? 0n : raw;
  return {
    subtotal: subtotal.toString(),
    shipping_total: shippingTotal.toString(),
    tax_total: taxTotal.toString(),
    discount_total: discountTotal.toString(),
    surcharge_total: surchargeTotal.toString(),
    total: total.toString(),
  };
}
