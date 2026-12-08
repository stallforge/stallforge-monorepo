import type { Plain, PluginContext } from '#sdk';

type Row = { id: string; version: number } & Record<string, Plain>;

export const MAX_GROUPS_PER_CUSTOMER = 50;
const TABLE = 'customer_group_links';

function problem(message: string): Error {
  return Object.assign(new Error(message), { code: 'bad_input' });
}

/** Sorted, de-duplicated ids. Anything but a short list of non-empty strings is refused. */
export function parseGroupIds(value: unknown): string[] {
  if (!Array.isArray(value)) throw problem('group_ids must be a list');
  if (value.length > MAX_GROUPS_PER_CUSTOMER) {
    throw problem(`group_ids holds at most ${MAX_GROUPS_PER_CUSTOMER} ids`);
  }
  const ids = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || item === '' || item.length > 200) {
      throw problem('every group id must be a string of 1 to 200 characters');
    }
    ids.add(item);
  }
  return [...ids].sort();
}

async function rowOf(ctx: PluginContext, customerId: string): Promise<Row | undefined> {
  const found = await ctx.sdk.data.list({ table: TABLE, where: { customer_id: customerId }, limit: 1 });
  return found.items[0] as Row | undefined;
}

/** The group ids stored for a customer, or an empty list. */
export async function readGroupIds(ctx: PluginContext, customerId: string): Promise<string[]> {
  const row = await rowOf(ctx, customerId);
  if (row === undefined || !Array.isArray(row.group_ids)) return [];
  return row.group_ids.filter((item): item is string => typeof item === 'string');
}

/** Replace the stored list. An empty list removes the row. Safe to repeat. */
export async function writeGroupIds(ctx: PluginContext, customerId: string, groupIds: string[]): Promise<void> {
  const row = await rowOf(ctx, customerId);
  if (groupIds.length === 0) {
    if (row !== undefined) await ctx.sdk.data.delete({ table: TABLE, id: row.id });
    return;
  }
  if (row !== undefined) {
    await ctx.sdk.data.adjust({ table: TABLE, id: row.id, set: { group_ids: groupIds } });
    return;
  }
  const made = await ctx.sdk.data.insert_if_absent({
    table: TABLE,
    key: ['customer_id'],
    row: { customer_id: customerId, group_ids: groupIds },
  });
  if (!made.inserted) {
    await ctx.sdk.data.adjust({ table: TABLE, id: made.row.id, set: { group_ids: groupIds } });
  }
}
