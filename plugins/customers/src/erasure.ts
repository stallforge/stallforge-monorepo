import type { PluginContext } from '#sdk';
import { fail, listAll, loadCustomer, mapDataError } from './common.ts';

export const PLUGIN_NAME = 'customers';

const MAX_RETRIES = 3;

export async function anonymizeCustomerRows(
  ctx: PluginContext,
  customerId: string,
): Promise<{ anonymized: true; replayed: boolean }> {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    const existing = await loadCustomer(ctx, customerId);
    if (existing.status === 'anonymized') {
      return { anonymized: true, replayed: true };
    }
    const addresses = await listAll(ctx, 'addresses', { customer_id: customerId });
    const now = new Date().toISOString();
    const operations: Parameters<PluginContext['sdk']['data']['batch']>[0]['operations'] = [
      {
        op: 'update',
        table: 'customers',
        id: customerId,
        expected_version: existing.version,
        patch: {
          email: `anonymized-${customerId}@anonymized.invalid`,
          first_name: null,
          last_name: null,
          phone: null,
          marketing_opt_in: null,
          email_verified_at: null,
          status: 'anonymized',
          deleted_at: now,
          anonymized_at: now,
        },
      },
      ...addresses.map((address) => ({
        op: 'delete' as const,
        table: 'addresses',
        id: String(address.id),
      })),
    ];

    try {
      await ctx.sdk.data.batch({
        preconditions: [{ kind: 'version_is', table: 'customers', id: customerId, version: existing.version }],
        operations,
      });
      return { anonymized: true, replayed: false };
    } catch (error) {
      const code = (error as { code?: string })?.code;
      const batchIndex = (error as { details?: { batch_index?: number } })?.details?.batch_index;
      if (code === 'precondition_failed' || code === 'version_conflict') {
        continue;
      }
      if (code === 'not_found' && typeof batchIndex === 'number' && batchIndex > 0) {
        continue;
      }
      mapDataError(error);
    }
  }
  throw fail('conflict', `customer ${customerId} changed concurrently during anonymization`);
}
