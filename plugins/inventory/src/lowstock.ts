import type { Plain, Sdk } from '#sdk';

type Row = { id: string; version: number } & Record<string, Plain>;

function errorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  return typeof error.code === 'string' ? error.code : null;
}

const isRace = (error: unknown): boolean => {
  const code = errorCode(error);
  return code === 'precondition_failed' || code === 'version_conflict' || code === 'conflict';
};

/**
 * Called by announce with the variant's total across locations. A guarded flip of is_low makes the
 * crossing a single winner: of two concurrent callers only the one whose guard holds goes on to emit.
 */
export async function evaluateLowStock(sdk: Sdk, variantId: string, total: number): Promise<void> {
  const found = await sdk.data.list({ table: 'thresholds', where: { variant_id: variantId }, limit: 1 });
  const row = found.items[0] as Row | undefined;
  if (row === undefined) return;
  const threshold = Number(row.low_stock_threshold);
  const low = total <= threshold;
  const was = row.is_low === true;
  if (low === was) return;
  try {
    await sdk.data.adjust({
      table: 'thresholds',
      id: row.id,
      require: [{ field: 'is_low', op: 'eq', value: was }],
      set: { is_low: low },
    });
  } catch (error) {
    if (isRace(error)) return;
    throw error;
  }
  if (!low) return;
  try {
    await sdk.events.emit('stock.low', { variant_id: variantId, available: total, threshold });
  } catch (error) {
    try {
      await sdk.data.adjust({
        table: 'thresholds',
        id: row.id,
        require: [{ field: 'is_low', op: 'eq', value: true }],
        set: { is_low: false },
      });
    } catch (revert) {
      if (!isRace(revert)) throw revert;
    }
    throw error;
  }
}

/** Sum of `available` over every level of one variant. */
export async function totalFor(sdk: Sdk, variantId: string): Promise<number> {
  let sum = 0;
  let cursor: string | null = null;
  do {
    const page: { items: unknown[]; next_cursor: string | null } = await sdk.data.list({
      table: 'levels',
      where: { variant_id: variantId },
      limit: 200,
      ...(cursor === null ? {} : { cursor }),
    });
    for (const row of page.items as Row[]) sum += Number(row.available);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return sum;
}
