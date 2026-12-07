import { parseMinor } from '#sdk/money';

type Common = { min_subtotal?: string; valid_until?: string };
export type DiscountRule =
  | ({ type: 'percentage'; bps: number; product_ids?: string[] } & Common)
  | ({ type: 'fixed'; amount: string; product_ids?: string[] } & Common)
  | ({ type: 'free_shipping' } & Common);

export type RuleLine = { variant_id: string; product_id: string | null; gross: bigint };
export type RuleOutcome = { amounts: Map<string, bigint>; line_discounts: bigint[]; shipping_discount: bigint };

const MAX_PRODUCT_IDS = 100;

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

/** Math.min does not accept bigint. */
function smaller(a: bigint, b: bigint): bigint {
  if (a < b) return a;
  return b;
}

/** Shares of total across weights; the sum is min(total, sum of weights). */
export function allocate(total: bigint, weights: bigint[]): bigint[] {
  const sum = weights.reduce((a, b) => a + b, 0n);
  if (total <= 0n || sum <= 0n) return weights.map(() => 0n);
  const capped = smaller(total, sum);
  const shares = weights.map((w) => (capped * w) / sum);
  let left = capped - shares.reduce((a, b) => a + b, 0n);
  const order = weights
    .map((w, i) => ({ i, rem: (capped * w) % sum }))
    .sort((a, b) => (a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1));
  for (const entry of order) {
    if (left === 0n) break;
    shares[entry.i] += 1n;
    left -= 1n;
  }
  return shares;
}

function positiveDigits(value: unknown, label: string): string {
  if (typeof value !== 'string') throw fail('bad_input', `rule.${label} must be a positive digit string`);
  let parsed: bigint;
  try {
    parsed = parseMinor(value, `rule.${label}`);
  } catch (cause) {
    throw Object.assign(fail('bad_input', `rule.${label} must be a positive digit string`), { cause });
  }
  if (parsed <= 0n) throw fail('bad_input', `rule.${label} must be a positive digit string`);
  return value;
}

function productIds(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MAX_PRODUCT_IDS ||
    value.some((entry) => typeof entry !== 'string' || entry === '')
  ) {
    throw fail('bad_input', `rule.product_ids must be an array of 1 to ${MAX_PRODUCT_IDS} non-empty strings`);
  }
  return [...(value as string[])];
}

/** Validate a stored or submitted rule object; unknown keys and bad values fail with bad_input. */
export function parseRule(value: unknown): DiscountRule {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw fail('bad_input', 'rule must be an object');
  }
  const raw = value as Record<string, unknown>;
  const type = raw.type;
  const allowed =
    type === 'percentage'
      ? ['type', 'bps', 'product_ids', 'min_subtotal', 'valid_until']
      : type === 'fixed'
        ? ['type', 'amount', 'product_ids', 'min_subtotal', 'valid_until']
        : type === 'free_shipping'
          ? ['type', 'min_subtotal', 'valid_until']
          : null;
  if (allowed === null) throw fail('bad_input', 'rule.type must be percentage, fixed or free_shipping');
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) throw fail('bad_input', `rule must not include ${key}`);
  }

  const common: Common = {};
  if (raw.min_subtotal !== undefined) common.min_subtotal = positiveDigits(raw.min_subtotal, 'min_subtotal');
  if (raw.valid_until !== undefined) {
    if (typeof raw.valid_until !== 'string' || Number.isNaN(Date.parse(raw.valid_until))) {
      throw fail('bad_input', 'rule.valid_until must be a date-time string');
    }
    common.valid_until = raw.valid_until;
  }

  if (type === 'free_shipping') return { type, ...common };
  const targets = raw.product_ids === undefined ? {} : { product_ids: productIds(raw.product_ids) };
  if (type === 'percentage') {
    const bps = raw.bps;
    if (typeof bps !== 'number' || !Number.isInteger(bps) || bps < 1 || bps > 10000) {
      throw fail('bad_input', 'rule.bps must be an integer from 1 to 10000');
    }
    return { type, bps, ...targets, ...common };
  }
  return { type: 'fixed', amount: positiveDigits(raw.amount, 'amount'), ...targets, ...common };
}

/**
 * Evaluate rules in order against the live cart. Each rule sees only the gross and
 * shipping that earlier rules left, so no line or shipping amount goes below zero.
 */
export function evaluateRules(input: {
  rules: Array<{ key: string; rule: DiscountRule }>;
  lines: RuleLine[];
  shipping: bigint;
  now: Date;
}): RuleOutcome {
  const remaining = input.lines.map((line) => line.gross);
  const lineDiscounts = input.lines.map(() => 0n);
  const cartGross = input.lines.reduce((sum, line) => sum + line.gross, 0n);
  let shippingLeft = input.shipping;
  let shippingDiscount = 0n;
  const amounts = new Map<string, bigint>();

  for (const { key, rule } of input.rules) {
    if (rule.valid_until !== undefined && input.now.getTime() >= Date.parse(rule.valid_until)) {
      amounts.set(key, 0n);
      continue;
    }
    if (rule.min_subtotal !== undefined && cartGross < parseMinor(rule.min_subtotal, 'min_subtotal')) {
      amounts.set(key, 0n);
      continue;
    }
    if (rule.type === 'free_shipping') {
      const amount = shippingLeft;
      shippingDiscount += amount;
      shippingLeft = 0n;
      amounts.set(key, amount);
      continue;
    }

    const targets = rule.product_ids === undefined ? null : new Set(rule.product_ids);
    const eligible = input.lines.map(
      (line) => targets === null || (line.product_id !== null && targets.has(line.product_id)),
    );
    const weights = remaining.map((left, index) => (eligible[index] ? left : 0n));
    const base = weights.reduce((sum, weight) => sum + weight, 0n);
    let amount: bigint;
    if (rule.type === 'percentage') {
      amount = (base * BigInt(rule.bps)) / 10000n;
    } else {
      amount = smaller(parseMinor(rule.amount, 'amount'), base);
    }
    const shares = allocate(amount, weights);
    for (const [index, share] of shares.entries()) {
      remaining[index] -= share;
      lineDiscounts[index] += share;
    }
    amounts.set(key, amount);
  }

  return { amounts, line_discounts: lineDiscounts, shipping_discount: shippingDiscount };
}
