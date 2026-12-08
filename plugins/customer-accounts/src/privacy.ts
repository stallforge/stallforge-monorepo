import type { Plain, PluginContext } from '#sdk';
import { syncCustomerGroups } from './group-sync.ts';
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

export async function exportMyData(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const customerId = actorIdOf(request);

  const got = (await sdk.plugins.call({
    plugin: 'customers',
    service: 'get_customer',
    input: { customer_id: customerId },
  })) as { customer: CustomerView };

  const addresses = (await sdk.plugins.call({
    plugin: 'customers',
    service: 'list_addresses',
    input: { customer_id: customerId },
  })) as { items: Plain[] };

  const orders: Plain[] = [];
  let cursor: string | null = null;
  let ordersTruncated = false;
  for (let page = 0; page < 20; page += 1) {
    const listed = (await sdk.plugins.call({
      plugin: 'orders',
      service: 'list_by_customer',
      input: {
        customer_id: customerId,
        limit: 50,
        ...(cursor ? { cursor } : {}),
      },
    })) as { items: Plain[]; next_cursor: string | null };
    orders.push(...(listed.items ?? []));
    cursor = listed.next_cursor ?? null;
    if (cursor === null) break;
    if (page === 19) ordersTruncated = true;
  }

  const memberships = await sdk.data.list({
    table: 'group_memberships',
    where: { customer_id: customerId },
    limit: 200,
  });
  const groups: Array<{ id: string; name: string }> = [];
  for (const membership of memberships.items) {
    const groupId = String(membership.group_id);
    try {
      const group = await sdk.data.get({ table: 'customer_groups', id: groupId });
      groups.push({ id: group.id, name: String(group.name ?? '') });
    } catch (error) {
      if ((error as { code?: string })?.code !== 'not_found') throw error;
    }
  }

  const credentials = await credentialsFor(sdk, customerId);
  const passwordChangedAt =
    typeof credentials?.password_changed_at === 'string' ? credentials.password_changed_at : null;

  const bundle = {
    generated_at: now().toISOString(),
    customer: {
      id: got.customer.id,
      email: got.customer.email,
      first_name: got.customer.first_name,
      last_name: got.customer.last_name,
      phone: got.customer.phone,
      marketing_opt_in: got.customer.marketing_opt_in,
    },
    addresses: addresses.items ?? [],
    orders,
    orders_truncated: ordersTruncated,
    groups,
    account: {
      email_verified_at: got.customer.email_verified_at,
      password_changed_at: passwordChangedAt,
    },
  };

  await sdk.audit.record({ action: 'customer.data_exported', target: customerId });
  return reply(200, bundle);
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
  await syncCustomerGroups(ctx, customerId);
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
