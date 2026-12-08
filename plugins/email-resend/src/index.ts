import type { Plain, PluginContext, PluginModule } from '#sdk';
import { fail } from './errors.ts';
import { sendMessage } from './send.ts';

type Row = {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
} & Record<string, Plain>;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate() {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async describe(_input: Record<string, unknown>, _ctx: PluginContext) {
    return { channels: ['email'] };
  },

  async send(input: Record<string, unknown>, ctx: PluginContext) {
    return sendMessage(ctx, input);
  },

  async getStatus(input: Record<string, unknown>, ctx: PluginContext) {
    const obj = asRecord(input);
    const id = obj?.message_id;
    if (typeof id !== 'string' || id === '') throw fail('not_found', 'message was not found');
    let row: Row;
    try {
      row = (await ctx.sdk.data.get({ table: 'deliveries', id })) as Row;
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === 'not_found') throw fail('not_found', 'message was not found');
      throw error;
    }
    return {
      status: String(row.status),
      reason: row.reason === null || row.reason === undefined ? null : String(row.reason),
    };
  },

  async pruneDeliveriesJob(_input: unknown, ctx: PluginContext): Promise<Plain> {
    const nowIso = new Date().toISOString();
    const pageSize = 200;
    const pageCap = 100;
    let deleted = 0;
    let capped = false;
    // Re-list from the front each page: deleting while walking a cursor would skip rows.
    for (let pageNum = 0; pageNum < pageCap; pageNum += 1) {
      const page = await ctx.sdk.data.list({
        table: 'deliveries',
        where: { prune_after: { lte: nowIso } },
        order_by: { column: 'prune_after', direction: 'asc' },
        limit: pageSize,
      });
      for (const item of page.items) {
        await ctx.sdk.data.delete({ table: 'deliveries', id: String((item as Row).id) });
        deleted += 1;
      }
      if (page.items.length < pageSize) break;
      if (pageNum === pageCap - 1) capped = true;
    }
    return { deleted, capped };
  },
};
