import type { Plain, PluginContext } from '#sdk';
import { isCode, listAll, type Row, type Sdk, textOf } from './common.ts';

export const PLUGIN_NAME = 'fulfillment-records';

async function updateWithRetry(
  sdk: Sdk,
  table: string,
  id: string,
  expectedVersion: number,
  patch: Record<string, Plain>,
): Promise<void> {
  let version = expectedVersion;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await sdk.data.update({ table, id, expected_version: version, patch });
      return;
    } catch (error) {
      if (!isCode(error, 'version_conflict') || attempt === 2) throw error;
      const row = (await sdk.data.get({ table, id })) as Row;
      version = row.version;
    }
  }
}

export async function redactOrderRows(sdk: Sdk, orderId: string): Promise<void> {
  const notes = await listAll(sdk, 'order_notes', { order_id: orderId });
  for (const note of notes) {
    if (note.redacted === true) continue;
    await updateWithRetry(sdk, 'order_notes', note.id, note.version, {
      body: '[redacted]',
      redacted: true,
    });
  }

  const refunds = await listAll(sdk, 'refunds', { order_id: orderId });
  for (const refund of refunds) {
    if (refund.reason === null || refund.reason === undefined) continue;
    await updateWithRetry(sdk, 'refunds', refund.id, refund.version, { reason: null });
  }

  const fulfillments = await listAll(sdk, 'fulfillments', { order_id: orderId });
  for (const row of fulfillments) {
    const hasProvider = row.provider_data !== null && row.provider_data !== undefined;
    const hasUrl = row.tracking_url !== null && row.tracking_url !== undefined;
    if (!hasProvider && !hasUrl) continue;
    await updateWithRetry(sdk, 'fulfillments', row.id, row.version, {
      provider_data: null,
      tracking_url: null,
    });
  }
}

export async function onErasureRequested(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const requestId = textOf(input.request_id, 'request_id');
  const customerId = textOf(input.customer_id, 'customer_id');
  const orderIds: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 200; page += 1) {
    const result = (await ctx.sdk.plugins.call({
      plugin: 'orders',
      service: 'list_by_customer',
      input: { customer_id: customerId, limit: 50, ...(cursor ? { cursor } : {}) },
    })) as { items: Array<{ id: string }>; next_cursor: string | null };
    orderIds.push(...result.items.map((item) => item.id));
    cursor = result.next_cursor;
    if (cursor === null) break;
  }
  for (const orderId of orderIds) await redactOrderRows(ctx.sdk, orderId);
  await ctx.sdk.events.emit('privacy.erasure_completed', {
    request_id: requestId,
    plugin: PLUGIN_NAME,
  });
  return { completed: true, orders: orderIds.length };
}
