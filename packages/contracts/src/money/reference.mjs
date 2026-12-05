// BigInt reference implementation of the money and tax rules in specs/money.md.
// No JavaScript number ever holds an amount. Amounts go in and out as strings of minor units.

// Exponent (number of decimals) per ISO 4217 currency. A currency not listed here is refused.
// Compare this table with the current ISO 4217 list when it is extended and record the source and date.
export const EXPONENTS = Object.freeze({
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
  USD: 2,
  EUR: 2,
  GBP: 2,
  CHF: 2,
  CAD: 2,
  AUD: 2,
  NZD: 2,
  SEK: 2,
  NOK: 2,
  DKK: 2,
  PLN: 2,
  CZK: 2,
  HUF: 2,
  CNY: 2,
  INR: 2,
  BRL: 2,
  MXN: 2,
  ZAR: 2,
  SGD: 2,
  HKD: 2,
  TRY: 2,
  AED: 2,
  SAR: 2,
  ILS: 2,
  THB: 2,
  MYR: 2,
  PHP: 2,
  IDR: 2,
  RON: 2,
  BGN: 2,
});

export const MAX_MINOR_UNITS = 9223372036854775807n;
const BP = 10000n;

export function exponentFor(currency) {
  if (typeof currency !== 'string' || !Object.hasOwn(EXPONENTS, currency)) {
    throw new RangeError(`unknown_currency: ${String(currency)}`);
  }
  return EXPONENTS[currency];
}

// Strict check for an amount that arrives from outside (API input). Returns a BigInt.
export function assertWireAmount(value, label = 'amount') {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(value)) {
    throw new TypeError(`${label} must be a canonical string of decimal digits`);
  }
  const amount = BigInt(value);
  if (amount > MAX_MINOR_UNITS) throw new RangeError(`amount_out_of_range: ${label} is larger than ${MAX_MINOR_UNITS}`);
  return amount;
}

// Used inside the calculation: digits only, no upper bound.
export function parseMinor(value, label = 'amount') {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) {
    throw new TypeError(`${label} must be a string of decimal digits`);
  }
  return BigInt(value);
}

// Rounds the non-negative fraction n / d to an integer.
export function roundDiv(n, d, mode = 'half_up') {
  if (mode !== 'half_up' && mode !== 'half_even') throw new Error(`unknown rounding mode ${mode}`);
  if (n < 0n || d <= 0n) throw new RangeError('roundDiv needs n >= 0 and d > 0');
  const quotient = n / d;
  const twice = (n % d) * 2n;
  if (twice > d) return quotient + 1n;
  if (twice < d) return quotient;
  if (mode === 'half_up') return quotient + 1n;
  return quotient % 2n === 0n ? quotient : quotient + 1n;
}

// Largest-remainder allocation of total over weights. The total is capped at the sum of the weights.
export function allocate(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0n);
  if (sum === 0n) return weights.map(() => 0n);
  // biome-ignore lint/complexity/useMathMinMax: Math.min does not accept bigint values.
  const capped = total < sum ? total : sum;
  const shares = weights.map((w) => (capped * w) / sum);
  const remainders = weights.map((w) => (capped * w) % sum);
  const leftover = Number(capped - shares.reduce((a, b) => a + b, 0n));
  const order = weights
    .map((_, index) => index)
    .sort((a, b) => {
      if (remainders[a] === remainders[b]) return a - b;
      return remainders[a] > remainders[b] ? -1 : 1;
    });
  for (let k = 0; k < leftover; k += 1) shares[order[k]] += 1n;
  return shares;
}

export function calculateBig(cart) {
  const mode = cart.rounding_mode ?? 'half_up';
  const policy = cart.inclusive_policy ?? null;
  if (policy !== null && policy !== 'keep_gross' && policy !== 'keep_net')
    throw new Error(`unknown inclusive policy ${policy}`);
  const exponent = exponentFor(cart.currency);
  if (cart.exponent !== undefined && cart.exponent !== exponent) {
    throw new Error(`currency ${cart.currency} does not have exponent ${cart.exponent}`);
  }
  const rows = cart.lines.map((line) => {
    if (!Number.isInteger(line.qty) || line.qty < 0) throw new RangeError('qty must be a non-negative integer');
    if (line.free_shipping === true && line.kind !== 'shipping')
      throw new Error('free_shipping is only valid on a shipping line');
    const subtotal = parseMinor(line.unit_price_minor, 'unit_price_minor') * BigInt(line.qty);
    let discount = 0n;
    if (line.discount_pct_bp !== null && line.discount_pct_bp !== undefined) {
      discount += roundDiv(subtotal * BigInt(line.discount_pct_bp), BP, mode);
    }
    if (line.free_shipping === true) discount += subtotal;
    return { line, subtotal, discount: discount > subtotal ? subtotal : discount };
  });
  if (cart.order_discount_fixed_minor !== null && cart.order_discount_fixed_minor !== undefined) {
    const targets = rows.filter((row) => row.line.kind === 'item');
    const shares = allocate(
      parseMinor(cart.order_discount_fixed_minor, 'order_discount_fixed_minor'),
      targets.map((row) => row.subtotal),
    );
    targets.forEach((row, index) => {
      row.discount += shares[index];
      if (row.discount > row.subtotal) row.discount = row.subtotal;
    });
  }
  const lines = rows.map(({ line, subtotal, discount }) => {
    const taxable = subtotal - discount;
    const rate = BigInt(line.rate_bp);
    let tax;
    let total;
    if (policy === null) {
      tax = roundDiv(taxable * rate, BP, mode);
      total = taxable + tax;
    } else if (policy === 'keep_gross') {
      tax = roundDiv(taxable * rate, BP + rate, mode);
      total = taxable;
    } else {
      const origin =
        line.origin_rate_bp === null || line.origin_rate_bp === undefined ? rate : BigInt(line.origin_rate_bp);
      const net = taxable - roundDiv(taxable * origin, BP + origin, mode);
      tax = roundDiv(net * rate, BP, mode);
      total = net + tax;
    }
    return { id: line.id, qty: BigInt(line.qty), subtotal, discount, taxable, tax, total };
  });
  const sum = (key) => lines.reduce((acc, l) => acc + l[key], 0n);
  return {
    lines,
    order: {
      subtotal: sum('subtotal'),
      discount_total: sum('discount'),
      tax_total: sum('tax'),
      grand_total: sum('total'),
    },
  };
}

export function refundBig(cart, events = cart.refund_events ?? [], calculated = calculateBig(cart)) {
  const mode = cart.rounding_mode ?? 'half_up';
  const byId = new Map(calculated.lines.map((l) => [l.id, l]));
  const refundedQty = new Map();
  const paid = new Map();
  return events.map((event) => {
    const lines = {};
    let total = 0n;
    let tax = 0n;
    for (const [id, quantity] of Object.entries(event)) {
      const line = byId.get(id);
      if (!line) throw new Error(`refund names an unknown line ${id}`);
      if (!Number.isInteger(quantity) || quantity < 0)
        throw new RangeError('refund quantity must be a non-negative integer');
      const cumulativeQty = (refundedQty.get(id) ?? 0n) + BigInt(quantity);
      if (cumulativeQty > line.qty) throw new RangeError(`refund of line ${id} exceeds its quantity`);
      refundedQty.set(id, cumulativeQty);
      if (line.qty === 0n) {
        lines[id] = { total: 0n, tax: 0n };
        paid.set(id, { total: 0n, tax: 0n });
        continue;
      }
      const cumulativeTotal = roundDiv(line.total * cumulativeQty, line.qty, mode);
      const cumulativeTax = roundDiv(line.tax * cumulativeQty, line.qty, mode);
      const before = paid.get(id) ?? { total: 0n, tax: 0n };
      lines[id] = { total: cumulativeTotal - before.total, tax: cumulativeTax - before.tax };
      paid.set(id, { total: cumulativeTotal, tax: cumulativeTax });
      total += lines[id].total;
      tax += lines[id].tax;
    }
    return { lines, total, tax };
  });
}

const text = (value) => value.toString();

export function calculate(cart) {
  const result = calculateBig(cart);
  const lines = {};
  for (const l of result.lines) {
    lines[l.id] = {
      subtotal: text(l.subtotal),
      discount: text(l.discount),
      taxable: text(l.taxable),
      tax: text(l.tax),
      total: text(l.total),
    };
  }
  const o = result.order;
  return {
    lines,
    order: {
      subtotal: text(o.subtotal),
      discount_total: text(o.discount_total),
      tax_total: text(o.tax_total),
      grand_total: text(o.grand_total),
    },
  };
}

export function refund(cart, events = cart.refund_events ?? []) {
  return refundBig(cart, events).map((event) => {
    const lines = {};
    for (const [id, amounts] of Object.entries(event.lines))
      lines[id] = { total: text(amounts.total), tax: text(amounts.tax) };
    return { lines, total: text(event.total), tax: text(event.tax) };
  });
}

// The full evaluation in the same shape as `expected` in the vector file.
export function evaluateCart(cart) {
  const calculated = calculate(cart);
  return { lines: calculated.lines, order: calculated.order, refunds: refund(cart) };
}
