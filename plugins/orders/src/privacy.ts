import type { Plain } from '#sdk';
import { emailHashOf, normalizeEmail } from './email.ts';
import { applyOrderChange, fail, listAll, type OrdersSdk, type Row, withFreshOrder } from './transitions.ts';

const HASH_RE = /^[0-9a-f]{64}$/;
const ANON_SUMMARY = { fields: ['email', 'email_normalized', 'email_hash', 'billing_address', 'ship_to'] };

function requiredText(input: Record<string, Plain>, key: string): string {
  const value = input[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw fail('bad_input', `${key} must be a non-empty string`);
  }
  return value.trim();
}

async function anonymizeRow(sdk: OrdersSdk, row: Row): Promise<void> {
  await withFreshOrder(sdk, row.id, async (fresh) => {
    const shipTo =
      fresh.ship_to !== null && typeof fresh.ship_to === 'object' && !Array.isArray(fresh.ship_to)
        ? (fresh.ship_to as Record<string, Plain>)
        : {};
    if (shipTo.anonymized === true) return;
    await applyOrderChange(sdk, {
      order: fresh,
      patch: {
        email: null,
        email_normalized: '',
        email_hash: '',
        billing_address: null,
        ship_to: {
          country: typeof shipTo.country === 'string' ? shipTo.country : null,
          anonymized: true,
        },
      },
      kind: 'contact_anonymized',
      summary: ANON_SUMMARY,
      actor: 'system',
    });
  });
}

export async function backfillEmailNormalized(sdk: OrdersSdk, limit = 100): Promise<{ updated: number }> {
  const page = await sdk.data.list({
    table: 'orders',
    where: { email_normalized: null },
    limit,
  });
  let updated = 0;
  for (const row of page.items) {
    const normalized = normalizeEmail(row.email);
    const hash = await emailHashOf(sdk, normalized);
    const changed = await withFreshOrder(sdk, row.id, async (fresh) => {
      if (fresh.email_normalized !== null) return false;
      await applyOrderChange(sdk, {
        order: fresh,
        patch: { email_normalized: normalized, email_hash: hash },
        kind: 'contact_index',
        summary: { fields: ['email_normalized', 'email_hash'] },
        actor: 'system',
      });
      return true;
    });
    if (changed) updated += 1;
  }
  return { updated };
}

export async function anonymizeCustomerOrders(sdk: OrdersSdk, customerId: string): Promise<void> {
  const rows = await listAll(sdk, { table: 'orders', where: { customer_id: customerId } });
  for (const row of rows) {
    await anonymizeRow(sdk, row);
  }
}

export async function anonymizeGuestOrdersByHash(sdk: OrdersSdk, emailHash: string): Promise<void> {
  if (!HASH_RE.test(emailHash)) return;
  const rows = await listAll(sdk, { table: 'orders', where: { email_hash: emailHash } });
  for (const row of rows) {
    await anonymizeRow(sdk, row);
  }
}

export async function onErasureRequested(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw fail('bad_input', 'erasure payload must be an object');
  }
  const requestId = requiredText(input, 'request_id');
  const customerId = requiredText(input, 'customer_id');
  await anonymizeCustomerOrders(sdk, customerId);
  if (typeof input.email_hash === 'string') {
    await anonymizeGuestOrdersByHash(sdk, input.email_hash);
  }
  await sdk.events.emit('privacy.erasure_completed', { request_id: requestId, plugin: 'orders' });
  return { done: true };
}
