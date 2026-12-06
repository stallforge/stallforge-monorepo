// Pure payment ledger arithmetic. Rows are authorizations, captures, refunds and voids, each on one
// tender of an order. Only rows whose status is `succeeded` count as money; a pending refund or
// capture holds its share of the balance so two concurrent operations cannot overspend it.
// Invariant per tender: authorized >= captured >= refunded, and a voided tender is never captured.
import { fail } from './transitions.ts';

export type LedgerRow = {
  kind?: unknown;
  status?: unknown;
  amount?: unknown;
  tender?: unknown;
  provider?: unknown;
  op_key?: unknown;
  id?: unknown;
  [column: string]: unknown;
};
export type Totals = {
  authorized: bigint;
  captured: bigint;
  refunded: bigint;
  voided: bigint;
  pendingCaptures: bigint;
  pendingRefunds: bigint;
};
export type Operation = { kind: 'authorization' | 'capture' | 'refund' | 'void'; tender: number; amount: bigint };
export type Part = { tender: number; amount: bigint };
type Sums = { authorized: string; captured: string; refunded: string; voided: string };
export type LedgerSummary = { total: Sums; tenders: (Sums & { tender: number; provider: string | null })[] };

const POSITIVE = /^[1-9][0-9]{0,18}$/;

/** Rows written before tenders existed belong to the first tender. */
export function tenderOf(row: { [column: string]: unknown }): number {
  return typeof row.tender === 'number' ? row.tender : 0;
}

export function totalsOf(rows: LedgerRow[], options: { tender?: number; ignoreOpKey?: string } = {}): Totals {
  const totals: Totals = {
    authorized: 0n,
    captured: 0n,
    refunded: 0n,
    voided: 0n,
    pendingCaptures: 0n,
    pendingRefunds: 0n,
  };
  for (const row of rows) {
    if (options.tender !== undefined && tenderOf(row) !== options.tender) continue;
    const amount = BigInt(String(row.amount));
    if (row.status === 'succeeded') {
      if (row.kind === 'authorization') totals.authorized += amount;
      else if (row.kind === 'capture') totals.captured += amount;
      else if (row.kind === 'refund') totals.refunded += amount;
      else if (row.kind === 'void') totals.voided += amount;
    } else if (row.status === 'pending' && (options.ignoreOpKey === undefined || row.op_key !== options.ignoreOpKey)) {
      if (row.kind === 'refund') totals.pendingRefunds += amount;
      else if (row.kind === 'capture') totals.pendingCaptures += amount;
    }
  }
  return totals;
}

function sums(t: Totals): Sums {
  return {
    authorized: String(t.authorized),
    captured: String(t.captured),
    refunded: String(t.refunded),
    voided: String(t.voided),
  };
}

export function tendersIn(rows: LedgerRow[]): number[] {
  return [...new Set(rows.map((row) => tenderOf(row)))].sort((a, b) => a - b);
}

/** Totals per tender and for the whole order, as digit strings. */
export function summarize(rows: LedgerRow[]): LedgerSummary {
  return {
    total: sums(totalsOf(rows)),
    tenders: tendersIn(rows).map((tender) => {
      const mine = rows.filter((row) => tenderOf(row) === tender);
      const source = mine.find((row) => row.kind === 'authorization') ?? mine[0];
      return {
        tender,
        provider: typeof source?.provider === 'string' ? source.provider : null,
        ...sums(totalsOf(mine)),
      };
    }),
  };
}

export function derivePaymentState(t: Totals): string {
  if (t.refunded > 0n) return t.refunded >= t.captured ? 'refunded' : 'partially_refunded';
  if (t.captured > 0n) return t.captured >= t.authorized ? 'captured' : 'partially_captured';
  if (t.voided > 0n && t.voided >= t.authorized) return 'voided';
  return t.authorized > 0n ? 'authorized' : 'not_paid';
}

/** True when one tender's totals keep authorized >= captured >= refunded and no capture after a void. */
export function holdsInvariant(t: Totals): boolean {
  return (
    t.captured <= t.authorized &&
    t.refunded <= t.captured &&
    t.voided <= t.authorized &&
    !(t.voided > 0n && t.captured > 0n)
  );
}

/** Refuse, as bad_input, an operation that would break the invariant of its tender. */
export function checkOperation(rows: LedgerRow[], op: Operation, options: { ignoreOpKey?: string } = {}): void {
  if (op.amount <= 0n) throw fail('bad_input', 'an amount must be above zero');
  const t = totalsOf(rows, { tender: op.tender, ignoreOpKey: options.ignoreOpKey });
  const details = { tender: op.tender };
  switch (op.kind) {
    case 'authorization':
      if (t.authorized > 0n) throw fail('bad_input', 'this tender is already authorized', details);
      return;
    case 'capture': {
      if (t.voided > 0n) throw fail('bad_input', 'a voided tender cannot be captured', details);
      const remaining = t.authorized - t.captured - t.pendingCaptures;
      if (op.amount > remaining) {
        throw fail('bad_input', 'capture is more than the authorized amount', {
          ...details,
          remaining: String(remaining),
        });
      }
      return;
    }
    case 'refund': {
      const balance = t.captured - t.refunded - t.pendingRefunds;
      if (op.amount > balance) {
        throw fail('bad_input', 'refund is more than the captured amount left', {
          ...details,
          balance: String(balance),
        });
      }
      return;
    }
    case 'void':
      if (t.captured > 0n || t.voided > 0n || op.amount > t.authorized) {
        throw fail('bad_input', 'only an uncaptured authorization can be voided', details);
      }
      return;
  }
}

function positive(value: unknown, label: string): bigint {
  if (typeof value !== 'string' || !POSITIVE.test(value)) {
    throw fail('bad_input', `${label} must be a string of minor units above zero`);
  }
  return BigInt(value);
}

function fill(open: Part[], amount: bigint | null, nothing: string, tooMuch: string): Part[] {
  const available = open.reduce((sum, part) => sum + part.amount, 0n);
  if (available <= 0n) throw fail('bad_input', nothing);
  if (amount === null) return open.filter((part) => part.amount > 0n);
  if (amount > available) throw fail('bad_input', tooMuch, { balance: String(available) });
  const parts: Part[] = [];
  let left = amount;
  for (const part of open) {
    if (left === 0n) break;
    // biome-ignore lint/complexity/useMathMinMax: Math.min does not accept bigint values.
    const take = part.amount < left ? part.amount : left;
    if (take > 0n) parts.push({ tender: part.tender, amount: take });
    left -= take;
  }
  return parts;
}

/** Capture plan: tenders first to last, each up to what is still authorized and not voided. */
export function planCapture(rows: LedgerRow[], requested?: string, options: { ignoreOpKey?: string } = {}): Part[] {
  const amount = requested === undefined ? null : positive(requested, 'amount');
  const open = tendersIn(rows).map((tender) => {
    const t = totalsOf(rows, { tender, ignoreOpKey: options.ignoreOpKey });
    return { tender, amount: t.voided > 0n ? 0n : t.authorized - t.captured - t.pendingCaptures };
  });
  return fill(open, amount, 'nothing is left to capture', 'capture is more than the authorized amount');
}

/** Refund plan: tenders last to first (or one tender), each up to its captured-minus-refunded balance. */
export function planRefund(
  rows: LedgerRow[],
  requested: unknown,
  tender?: number,
  options: { ignoreOpKey?: string } = {},
): Part[] {
  const amount = positive(requested, 'amount');
  const chosen = tender === undefined ? tendersIn(rows).reverse() : [tender];
  const open = chosen.map((index) => {
    const t = totalsOf(rows, { tender: index, ignoreOpKey: options.ignoreOpKey });
    return { tender: index, amount: t.captured - t.refunded - t.pendingRefunds };
  });
  return fill(open, amount, 'nothing is captured to refund', 'refund is more than the captured amount left');
}
