import type { Plain, PluginContext } from '#sdk';
import {
  type AccountsSdk,
  actorIdOf,
  bodyOf,
  type CustomerView,
  fail,
  now,
  onlyKeys,
  type RouteRequest,
  type Row,
  reply,
  sdkOf,
} from './support.ts';

const DELETION_KEYS = ['password'] as const;

async function credentialsFor(sdk: AccountsSdk, customerId: string): Promise<Row | null> {
  const listed = await sdk.data.list({
    table: 'customer_credentials',
    where: { customer_id: customerId },
    limit: 1,
  });
  return listed.items[0] ?? null;
}

/** Delete every row matching `where`, in pages of 50. Filter columns must be indexed. */
export async function deleteAll(ctx: PluginContext, table: string, where: Record<string, string>): Promise<number> {
  const sdk = sdkOf(ctx);
  let removed = 0;
  for (;;) {
    const page = await sdk.data.list({ table, where, limit: 50 });
    if (page.items.length === 0) break;
    await sdk.data.batch({
      operations: page.items.map((row) => ({ op: 'delete', table, id: row.id })),
    });
    removed += page.items.length;
  }
  return removed;
}

export async function requestDeletion(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const customerId = actorIdOf(request);
  const body = bodyOf(request);
  onlyKeys(body, DELETION_KEYS);
  if (typeof body.password !== 'string') throw fail('bad_input', 'password must be text');

  const row = await credentialsFor(sdk, customerId);
  if (!row) {
    throw fail('unauthenticated', 'invalid credentials', { reason: 'invalid_credentials' });
  }

  const verify = await sdk.crypto.password_verify({
    password: body.password,
    hash: String(row.password_hash),
  });
  if (!verify.ok) {
    throw fail('unauthenticated', 'invalid credentials', { reason: 'invalid_credentials' });
  }

  if (typeof row.deletion_requested_at === 'string' && row.deletion_requested_at !== '') {
    return reply(202, { status: 'pending' });
  }

  const found = (await sdk.plugins.call({
    plugin: 'customers',
    service: 'get_customer',
    input: { customer_id: customerId },
  })) as { customer: CustomerView };
  const email = typeof found.customer?.email === 'string' ? found.customer.email : '';
  const emailHash = await sdk.crypto.sha256({ data_text: email.trim().toLowerCase() });
  const requestedAt = now().toISOString();

  await sdk.data.adjust({
    table: 'customer_credentials',
    id: row.id,
    set: { deletion_requested_at: requestedAt },
  });

  await sdk.events.emit('customer.deletion_requested', {
    customer_id: customerId,
    requested_at: requestedAt,
    email_hash: emailHash,
  });
  await sdk.audit.record({ action: 'customer.deletion_requested', target: customerId });

  return reply(202, { status: 'pending' });
}

export async function onErasureRequested(payload: Record<string, Plain>, ctx: PluginContext) {
  const body = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const requestId = body.request_id;
  const customerId = body.customer_id;
  if (typeof requestId !== 'string' || requestId === '') {
    throw fail('bad_input', 'request_id is required');
  }
  if (typeof customerId !== 'string' || customerId === '') {
    throw fail('bad_input', 'customer_id is required');
  }

  await deleteAll(ctx, 'customer_tokens', { customer_id: customerId });
  await deleteAll(ctx, 'group_memberships', { customer_id: customerId });
  await deleteAll(ctx, 'customer_credentials', { customer_id: customerId });
  await sdkOf(ctx).sessions.revoke_customer({ customer_id: customerId });
  await sdkOf(ctx).audit.record({
    action: 'customer_accounts.erased',
    target: customerId,
    details: { request_id: requestId },
  });
  await sdkOf(ctx).events.emit('privacy.erasure_completed', {
    request_id: requestId,
    plugin: ctx.plugin.name,
  });
  return { ok: true };
}
