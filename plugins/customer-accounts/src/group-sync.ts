import type { Plain, PluginContext } from '#sdk';

export const MAX_GROUPS_PER_CUSTOMER = 50;
const PAGE = 200;

type Row = { id: string } & Record<string, Plain>;

/** The group ids a customer belongs to, read from this plugin's memberships. `exceptGroupId` leaves one group out. */
export async function groupIdsOf(ctx: PluginContext, customerId: string, exceptGroupId?: string): Promise<string[]> {
  const ids = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: { items: unknown[]; next_cursor: string | null } = await ctx.sdk.data.list({
      table: 'group_memberships',
      where: { customer_id: customerId },
      limit: PAGE,
      ...(cursor === null ? {} : { cursor }),
    });
    for (const row of page.items as Row[]) {
      const groupId = String(row.group_id);
      if (groupId !== exceptGroupId) ids.add(groupId);
    }
    cursor = page.next_cursor;
  } while (cursor !== null);
  return [...ids].sort();
}

/** Push the customer's full group list to the cart. An empty list clears it. Safe to repeat. */
export async function syncCustomerGroups(
  ctx: PluginContext,
  customerId: string,
  exceptGroupId?: string,
): Promise<string[]> {
  const groupIds = await groupIdsOf(ctx, customerId, exceptGroupId);
  await ctx.sdk.plugins.call({
    plugin: 'cart',
    service: 'set_customer_groups',
    input: { customer_id: customerId, group_ids: groupIds },
  });
  return groupIds;
}
