// Transition engine: every write to an order goes through applyOrderChange, which checks each
// state move against the host states area, then writes the order update, transition rows and one
// change row in a single batch guarded by the order version. Change seq equals the order version
// after the write.
import type { Plain } from '#sdk';

export type Row = { id: string; version: number; [column: string]: unknown };
type Op = Record<string, unknown>;

export type OrdersSdk = {
  data: {
    get(input: Op): Promise<Row>;
    list(input: Op): Promise<{ items: Row[]; next_cursor: string | null }>;
    insert(input: Op): Promise<Row>;
    insert_if_absent(input: Op): Promise<{ inserted: boolean; row: Row }>;
    update(input: Op): Promise<Row>;
    delete(input: Op): Promise<unknown>;
    batch(input: { operations: Op[]; preconditions?: Op[] }): Promise<{ results: unknown[] }>;
  };
  settings: { get(key: string): Promise<string | number | boolean | null> };
  events: { emit(name: string, payload?: Plain): Promise<unknown> };
  audit: { record(input: { action: string; target?: string; details?: Plain }): Promise<unknown> };
  numbers: {
    allocate(
      input: Op,
    ): Promise<{ series: string; number: string; value: number; issued_at: string; created: boolean }>;
    void(input: Op): Promise<unknown>;
  };
  states: { check(input: { dimension: string; from: string; to: string }): Promise<{ allowed: true }> };
  slots: { call(input: { slot: string; handler: string; input: Plain; provider?: string }): Promise<Plain> };
  plugins: { call(input: { plugin: string; service: string; input: Plain }): Promise<Plain> };
  crypto: { sha256(input: { data_text: string }): Promise<string> };
};

export const DIMENSIONS = ['order', 'payment', 'fulfillment', 'return'] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export const STATE_COLUMN: Record<Dimension, string> = {
  order: 'state',
  payment: 'payment_state',
  fulfillment: 'fulfillment_state',
  return: 'return_state',
};

export function fail(code: string, message: string, details: Record<string, Plain> | null = null): Error {
  return Object.assign(new Error(message), { code, details });
}

export const isCode = (error: unknown, ...codes: string[]): boolean =>
  codes.includes((error as { code?: string } | null)?.code ?? '');

export const isStale = (error: unknown): boolean =>
  isCode(error, 'conflict') && (error as { details?: { reason?: string } | null }).details?.reason === 'stale_version';

export function actorOf(input: Record<string, unknown>): string {
  const actor = input.actor as { id?: unknown } | undefined;
  return typeof actor?.id === 'string' && actor.id !== '' ? actor.id : 'staff';
}

export function placementStates(input: { authorization: 'authorized' | 'captured' | 'pending' | 'draft' }) {
  const rest = { fulfillment_state: 'unfulfilled', return_state: 'none' };
  switch (input.authorization) {
    case 'authorized':
      return { state: 'open', payment_state: 'authorized', ...rest };
    case 'captured':
      return { state: 'open', payment_state: 'captured', ...rest };
    case 'pending':
      return { state: 'pending', payment_state: 'not_paid', ...rest };
    case 'draft':
      return { state: 'draft', payment_state: 'not_paid', ...rest };
  }
}

/** First change row of an order, written right after the order row exists. */
export function initialChange(orderId: string, kind: string, at: string, actor: string): Op {
  return { table: 'order_changes', row: { order_id: orderId, seq: 1, kind, summary: {}, actor, at } };
}

export async function listAll(sdk: Pick<OrdersSdk, 'data'>, input: Op): Promise<Row[]> {
  const items: Row[] = [];
  let cursor: string | null = null;
  do {
    const page = await sdk.data.list({ ...input, limit: 200, cursor });
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor);
  return items;
}

export type ChangeInput = {
  order: Row;
  transitions?: { dimension: Dimension; to: string }[];
  patch?: Record<string, unknown>;
  kind: string;
  summary?: Record<string, Plain>;
  actor: string;
  reason?: string | null;
  now?: string;
  extraOps?: Op[];
  extraPreconditions?: Op[];
};

/** Checks every move, then writes the order, transition rows, change row and any extra ops in one batch. */
export async function applyOrderChange(sdk: OrdersSdk, input: ChangeInput): Promise<Row> {
  const previous = (globalThis as { __orders_write_via__?: string }).__orders_write_via__;
  (globalThis as { __orders_write_via__?: string }).__orders_write_via__ = 'applyOrderChange';
  try {
    const { order } = input;
    const at = input.now ?? new Date().toISOString();
    const patch: Record<string, unknown> = { ...(input.patch ?? {}) };
    const log: Op[] = [];
    const moves: Plain[] = [];
    for (const step of input.transitions ?? []) {
      const column = STATE_COLUMN[step.dimension];
      if (column in patch) throw fail('bad_input', `${column} is set twice in one change`);
      const from = String(order[column]);
      await sdk.states.check({ dimension: step.dimension, from, to: step.to });
      patch[column] = step.to;
      moves.push({ dimension: step.dimension, from, to: step.to });
      log.push({
        op: 'insert',
        table: 'order_transitions',
        row: {
          order_id: order.id,
          dimension: step.dimension,
          from_state: from,
          to_state: step.to,
          actor: input.actor,
          reason: input.reason ?? null,
          at,
        },
      });
    }
    if (Object.keys(patch).length === 0) throw fail('bad_input', 'an order change needs a patch or a transition');
    const operations: Op[] = [
      { op: 'update', table: 'orders', id: order.id, patch, expected_version: order.version },
      ...log,
      {
        op: 'insert',
        table: 'order_changes',
        row: {
          order_id: order.id,
          seq: order.version + 1,
          kind: input.kind,
          summary: { ...(input.summary ?? {}), moves },
          actor: input.actor,
          at,
        },
      },
      ...(input.extraOps ?? []),
    ];
    try {
      await sdk.data.batch({
        operations,
        preconditions: [
          { kind: 'version_is', table: 'orders', id: order.id, version: order.version },
          ...(input.extraPreconditions ?? []),
        ],
      });
    } catch (error) {
      if (isCode(error, 'precondition_failed', 'version_conflict')) {
        throw fail('conflict', 'the order changed while this change was prepared', { reason: 'stale_version' });
      }
      throw error;
    }
    return sdk.data.get({ table: 'orders', id: order.id });
  } finally {
    (globalThis as { __orders_write_via__?: string }).__orders_write_via__ = previous;
  }
}

export async function transitionOrder(
  sdk: OrdersSdk,
  input: { orderId: string; dimension: Dimension; to: string; reason?: string | null; actor: string; now?: string },
): Promise<Row> {
  const order = await sdk.data.get({ table: 'orders', id: input.orderId });
  const from = String(order[STATE_COLUMN[input.dimension]]);
  return applyOrderChange(sdk, {
    order,
    transitions: [{ dimension: input.dimension, to: input.to }],
    kind: 'transition',
    summary: { dimension: input.dimension, from, to: input.to },
    actor: input.actor,
    reason: input.reason ?? null,
    now: input.now,
  });
}

/** Re-reads the order and runs `run` again when the write lost a race. */
export async function withFreshOrder<T>(
  sdk: OrdersSdk,
  orderId: string,
  run: (order: Row) => Promise<T>,
  attempts = 3,
): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    const order = await sdk.data.get({ table: 'orders', id: orderId });
    try {
      return await run(order);
    } catch (error) {
      if (tries >= attempts || !isStale(error)) throw error;
    }
  }
}

const TRANSITION_KEYS = new Set(['dimension', 'to', 'reason']);

export function parseTransitionBody(body: unknown): { dimension: Dimension; to: string; reason: string | null } {
  const input = (body ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!TRANSITION_KEYS.has(key)) throw fail('bad_input', `unknown field ${key}`);
  }
  if (!DIMENSIONS.includes(input.dimension as Dimension)) throw fail('bad_input', 'dimension is not known');
  if (typeof input.to !== 'string' || !/^[a-z][a-z0-9_]{0,40}$/.test(input.to)) {
    throw fail('bad_input', 'to is not a state name');
  }
  if (input.reason !== undefined && (typeof input.reason !== 'string' || input.reason.length > 500)) {
    throw fail('bad_input', 'reason must be text up to 500 characters');
  }
  return {
    dimension: input.dimension as Dimension,
    to: input.to,
    reason: (input.reason as string | undefined) ?? null,
  };
}

/** Ensure the first change row exists; used when a crash left an order without its ledger row. */
export async function ensureInitialChange(
  sdk: Pick<OrdersSdk, 'data'>,
  orderId: string,
  at = new Date().toISOString(),
  actor = 'system',
): Promise<void> {
  const existing = await sdk.data.list({
    table: 'order_changes',
    where: { order_id: orderId, seq: 1 },
    limit: 1,
  });
  if (existing.items.length > 0) return;
  await sdk.data.insert(initialChange(orderId, 'placed', at, actor));
}
