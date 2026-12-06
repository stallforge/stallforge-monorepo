/** Epoch marker stored for an open start (timestamp_iso rejects an empty string). */
export const OPEN_START = '1970-01-01T00:00:00.000Z';

export type PriceRow = {
  id: string;
  variant_id: string;
  currency: string;
  market: string;
  customer_group: string;
  starts_at: string;
  ends_at: string | null;
  min_quantity: number;
  amount: string;
  includes_tax: boolean;
};

export type PriceContext = {
  quantity: number;
  market: string | null;
  customer_group: string | null;
  now: string;
};

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

export function isInstant(value: unknown): value is string {
  if (typeof value !== 'string' || !INSTANT.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19);
}

const at = (instant: string): number => Date.parse(instant);

/** A window is [starts_at, ends_at). An end that is not after the start is refused at write time. */
export function windowIsValid(startsAt: string, endsAt: string | null): boolean {
  return endsAt === null || at(endsAt) > at(startsAt);
}

export function isCandidate(row: PriceRow, context: PriceContext): boolean {
  if (row.market !== '' && row.market !== context.market) return false;
  if (row.customer_group !== '' && row.customer_group !== context.customer_group) return false;
  const now = at(context.now);
  if (at(row.starts_at) > now) return false;
  if (row.ends_at !== null && now >= at(row.ends_at)) return false;
  return row.min_quantity <= context.quantity;
}

/** Negative when `a` wins. Order: group row, market row, highest minimum quantity, latest start, lowest id. */
export function compareRows(a: PriceRow, b: PriceRow): number {
  const ranks = (row: PriceRow): number[] => [
    row.customer_group === '' ? 0 : 1,
    row.market === '' ? 0 : 1,
    row.min_quantity,
    at(row.starts_at),
  ];
  const left = ranks(a);
  const right = ranks(b);
  for (let i = 0; i < left.length; i += 1) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    if (l !== r) return r - l;
  }
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

export function pickPrice(rows: PriceRow[], context: PriceContext): PriceRow | null {
  let best: PriceRow | null = null;
  for (const row of rows) {
    if (!isCandidate(row, context)) continue;
    if (best === null || compareRows(row, best) < 0) best = row;
  }
  return best;
}
