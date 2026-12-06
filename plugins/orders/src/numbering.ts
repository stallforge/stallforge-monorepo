// Customer-facing order numbers and the purge of test orders.
// A number is allocated last, just before the order write, with the attempt id as the document id: a retry gets
// the same number back, so a failed attempt leaves no gap. Allocation runs in its own transaction (a plugin has
// no transaction handle), so a crash between allocation and the order write leaves a number that the retry
// reuses. Issued numbers are never updated or deleted. Purging voids a number and never reissues it.
import { fail, listAll, type OrdersSdk, type Row } from './transitions.ts';

export type StoreMode = 'test' | 'live';
export const CONFIRM_PHRASE = 'purge test orders';
const ORDER_DOCUMENT = 'order';
// Series names allow letters, digits and underscore only.
const SERIES: Record<StoreMode, string> = { live: 'order', test: 'order_test' };

export const seriesFor = (mode: StoreMode): string => SERIES[mode];

export async function readMode(sdk: Pick<OrdersSdk, 'settings'>): Promise<StoreMode> {
  return (await sdk.settings.get('mode')) === 'live' ? 'live' : 'test';
}

/** An attempt remembers the mode it started in, so a retry after a mode switch stays in the same series. */
export async function pickMode(
  sdk: Pick<OrdersSdk, 'settings'>,
  attempt: { is_test?: unknown } | null,
): Promise<StoreMode> {
  if (typeof attempt?.is_test === 'boolean') return attempt.is_test ? 'test' : 'live';
  return readMode(sdk);
}

export async function allocateOrderNumber(
  sdk: Pick<OrdersSdk, 'numbers'>,
  input: { attemptId: string; mode: StoreMode },
): Promise<{ series: string; number: string; is_test: boolean }> {
  const issued = await sdk.numbers.allocate({
    series: seriesFor(input.mode),
    document_type: ORDER_DOCUMENT,
    document_id: input.attemptId,
  });
  return { series: issued.series, number: issued.number, is_test: input.mode === 'test' };
}

export type PurgeCounts = {
  orders: number;
  order_lines: number;
  payments: number;
  order_transitions: number;
  order_changes: number;
  checkout_attempts: number;
  numbers_voided: number;
  remaining: boolean;
};

const BATCH = 50;
const ORDERS_PER_CALL = 100;

async function deleteRows(sdk: OrdersSdk, table: string, rows: Row[]): Promise<number> {
  for (let at = 0; at < rows.length; at += BATCH) {
    await sdk.data.batch({
      operations: rows.slice(at, at + BATCH).map((row) => ({ op: 'delete', table, id: row.id })),
    });
  }
  return rows.length;
}

/**
 * Deletes up to 100 test orders with everything under them. Per order: void the number first (a repeat is
 * harmless), delete the children, delete the order row last, so an interrupted run leaves a consistent subset
 * that the next run finishes. The caller loops while `remaining` is true.
 */
export async function purgeTestOrders(
  sdk: OrdersSdk,
  input: { confirm?: unknown; actor: string },
): Promise<PurgeCounts> {
  if (input.confirm !== CONFIRM_PHRASE) throw fail('bad_input', `confirm must be exactly "${CONFIRM_PHRASE}"`);
  const page = await sdk.data.list({ table: 'orders', where: { is_test: true }, limit: ORDERS_PER_CALL });
  const counts: PurgeCounts = {
    orders: 0,
    order_lines: 0,
    payments: 0,
    order_transitions: 0,
    order_changes: 0,
    checkout_attempts: 0,
    numbers_voided: 0,
    remaining: page.next_cursor !== null,
  };
  for (const order of page.items) {
    if (order.is_test !== true) continue;
    if (typeof order.number === 'string' && typeof order.series === 'string') {
      try {
        // The runtime numbers area asks for the document fields on void too.
        await sdk.numbers.void({
          series: order.series,
          number: order.number,
          reason: 'test order purged',
          document_type: ORDER_DOCUMENT,
          document_id: String(order.attempt_id),
        });
        counts.numbers_voided += 1;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code !== 'conflict' && code !== 'not_found') throw error;
      }
    }
    for (const table of ['order_changes', 'order_transitions', 'payments', 'order_lines'] as const) {
      counts[table] += await deleteRows(sdk, table, await listAll(sdk, { table, where: { order_id: order.id } }));
    }
    counts.checkout_attempts += await deleteRows(
      sdk,
      'checkout_attempts',
      await listAll(sdk, { table: 'checkout_attempts', where: { attempt_id: order.attempt_id } }),
    );
    await sdk.data.delete({ table: 'orders', id: order.id });
    counts.orders += 1;
  }
  await sdk.audit.record({ action: 'orders.purge_test', details: { ...counts, actor: input.actor } });
  return counts;
}
