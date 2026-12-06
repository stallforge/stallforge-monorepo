import { parseMinor, roundDiv } from '#sdk/money';

export const DEFAULT_CLASS = 'standard';
const NO_TAX = 'No tax';
const BP = 10000n;

/** `region` is an empty string for a rule that covers the whole country. */
export type TaxRule = {
  id: string;
  country: string;
  region: string;
  tax_class: string;
  rate_bps: number;
  name: string;
  jurisdiction: string | null;
  starts_at: string | null;
  ends_at: string | null;
  priority: number;
  active: boolean;
};

export type Destination = { country: string; region: string | null };
export type TaxLineInput = {
  line_id: string;
  amount: string;
  tax_class?: string | null;
  quantity: number;
};
export type LineTax = {
  line_id: string;
  tax: string;
  rate_bps: number;
  name: string;
  jurisdiction: string | null;
  rounding: 'half_up';
};
export type TaxResult = { lines: LineTax[]; shipping_tax: string; total_tax: string };

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

export function isInstant(value: unknown): value is string {
  if (typeof value !== 'string' || !INSTANT.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19);
}

export const classOf = (taxClass: string | null | undefined): string =>
  taxClass === null || taxClass === undefined || taxClass === '' ? DEFAULT_CLASS : taxClass;

export function ruleMatches(rule: TaxRule, destination: Destination, taxClass: string, now: number): boolean {
  if (!rule.active) return false;
  if (rule.country !== destination.country) return false;
  if (rule.region !== '' && rule.region !== destination.region) return false;
  if (rule.tax_class !== taxClass) return false;
  if (rule.starts_at !== null && Date.parse(rule.starts_at) > now) return false;
  if (rule.ends_at !== null && now >= Date.parse(rule.ends_at)) return false;
  return true;
}

/** Highest priority, then a rule with a region, then the lowest id. Exactly one rule applies. */
export function pickRule(rules: TaxRule[], destination: Destination, taxClass: string, now: number): TaxRule | null {
  let best: TaxRule | null = null;
  for (const rule of rules) {
    if (!ruleMatches(rule, destination, taxClass, now)) continue;
    if (best === null || beats(rule, best)) best = rule;
  }
  return best;
}

function beats(a: TaxRule, b: TaxRule): boolean {
  if (a.priority !== b.priority) return a.priority > b.priority;
  const aRegion = a.region !== '';
  const bRegion = b.region !== '';
  if (aRegion !== bRegion) return aRegion;
  return a.id < b.id;
}

/** amount * rate_bps / 10000, rounded half up. */
export const taxOn = (amount: bigint, rateBps: number): bigint => roundDiv(amount * BigInt(rateBps), BP, 'half_up');

export type CalculateInput = {
  destination: Destination;
  lines: TaxLineInput[];
  shipping: string | null;
  shippingTaxClass: string;
  rules: TaxRule[];
  now: number;
};

/** A destination with no rule is taxed at zero; the call never fails for lack of a rule. */
export function calculateTax(input: CalculateInput): TaxResult {
  let total = 0n;
  const lines = input.lines.map((line): LineTax => {
    const amount = parseMinor(line.amount, 'amount');
    const rule = pickRule(input.rules, input.destination, classOf(line.tax_class), input.now);
    const tax = rule === null ? 0n : taxOn(amount, rule.rate_bps);
    total += tax;
    return {
      line_id: line.line_id,
      tax: tax.toString(),
      rate_bps: rule === null ? 0 : rule.rate_bps,
      name: rule === null ? NO_TAX : rule.name,
      jurisdiction: rule === null ? null : rule.jurisdiction,
      rounding: 'half_up',
    };
  });
  let shippingTax = 0n;
  if (input.shipping !== null) {
    const rule = pickRule(input.rules, input.destination, classOf(input.shippingTaxClass), input.now);
    if (rule !== null) shippingTax = taxOn(parseMinor(input.shipping, 'shipping'), rule.rate_bps);
  }
  total += shippingTax;
  return { lines, shipping_tax: shippingTax.toString(), total_tax: total.toString() };
}
