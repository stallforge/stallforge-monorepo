import type { Plain, PluginContext } from '#sdk';
import { groupIdsOf, MAX_GROUPS_PER_CUSTOMER, syncCustomerGroups } from './group-sync.ts';
import { bodyOf, fail, isCode, onlyKeys, type RouteRequest, type Row, reply, sdkOf } from './support.ts';

const CREATE_KEYS = ['name', 'description'] as const;
const UPDATE_KEYS = ['name', 'description'] as const;
const MEMBER_KEYS = ['customer_id'] as const;

function mapDataError(error: unknown, reason?: string): never {
  if (isCode(error, 'conflict')) {
    throw fail('conflict', (error as Error).message || 'conflict', reason ? { reason } : null);
  }
  if (isCode(error, 'not_found')) {
    throw fail('not_found', (error as Error).message || 'not found');
  }
  throw error;
}

function textParam(params: Record<string, string> | undefined, key: string): string {
  const value = params?.[key];
  if (typeof value !== 'string' || value === '') {
    throw fail('bad_input', `${key} is required`);
  }
  return value;
}

function nameOf(value: unknown): string {
  if (typeof value !== 'string') throw fail('bad_input', 'name must be text');
  const name = value.trim();
  if (name.length < 1 || name.length > 80) throw fail('bad_input', 'name must be 1 to 80 characters');
  return name;
}

function descriptionOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw fail('bad_input', 'description must be text');
  if (value.length > 500) throw fail('bad_input', 'description must be at most 500 characters');
  return value;
}

function limitOf(query: Record<string, unknown> | undefined, fallback = 20): number {
  const raw = query?.limit;
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 50) throw fail('bad_input', 'limit must be 1 to 50');
  return n;
}

function cursorOf(query: Record<string, unknown> | undefined): string | undefined {
  const raw = query?.cursor;
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') throw fail('bad_input', 'cursor must be text');
  return raw;
}

function groupView(row: Row): { id: string; name: string; description: string | null } {
  return {
    id: row.id,
    name: String(row.name ?? ''),
    description: typeof row.description === 'string' ? row.description : null,
  };
}

export async function createGroup(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const body = bodyOf(request);
  onlyKeys(body, CREATE_KEYS);
  const name = nameOf(body.name);
  const description = descriptionOf(body.description);
  const row = await sdk.data
    .insert({
      table: 'customer_groups',
      row: { name, description },
    })
    .catch((error) => mapDataError(error, 'group_name_taken'));
  await sdk.audit.record({ action: 'customer_group.created', target: row.id });
  return reply(201, groupView(row));
}

export async function listGroups(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const limit = limitOf(request.query);
  const cursor = cursorOf(request.query);
  const page = await sdk.data.list({
    table: 'customer_groups',
    limit,
    ...(cursor ? { cursor } : {}),
  });
  return reply(200, {
    items: page.items.map(groupView),
    next_cursor: page.next_cursor,
  });
}

export async function getGroup(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const id = textParam(request.params, 'id');
  const row = await sdk.data.get({ table: 'customer_groups', id }).catch(mapDataError);
  const members = await sdk.data.list({
    table: 'group_memberships',
    where: { group_id: id },
    limit: 200,
  });
  return reply(200, {
    ...groupView(row),
    member_count: members.items.length,
    member_count_capped: members.next_cursor !== null,
  });
}

export async function updateGroup(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const id = textParam(request.params, 'id');
  const body = bodyOf(request);
  onlyKeys(body, UPDATE_KEYS);
  if (Object.keys(body).length === 0) throw fail('bad_input', 'at least one field is required');
  const set: Record<string, Plain> = {};
  if (body.name !== undefined) set.name = nameOf(body.name);
  if (body.description !== undefined) set.description = descriptionOf(body.description);
  const row = await sdk.data
    .adjust({ table: 'customer_groups', id, set })
    .catch((error) => mapDataError(error, 'group_name_taken'));
  await sdk.audit.record({ action: 'customer_group.updated', target: id });
  return reply(200, groupView(row));
}

export async function deleteGroup(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const id = textParam(request.params, 'id');
  for (;;) {
    const page = await sdk.data.list({ table: 'group_memberships', where: { group_id: id }, limit: 50 });
    if (page.items.length === 0) break;
    for (const row of page.items) {
      await syncCustomerGroups(ctx, String(row.customer_id), id);
    }
    await sdk.data.batch({
      operations: page.items.map((row) => ({ op: 'delete', table: 'group_memberships', id: row.id })),
    });
  }
  try {
    await sdk.data.delete({ table: 'customer_groups', id });
  } catch (error) {
    if (!isCode(error, 'not_found')) mapDataError(error);
  }
  await sdk.audit.record({ action: 'customer_group.deleted', target: id });
  return reply(200, { deleted: true });
}

export async function listGroupMembers(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const id = textParam(request.params, 'id');
  try {
    await sdk.data.get({ table: 'customer_groups', id });
  } catch (error) {
    mapDataError(error);
  }
  const limit = limitOf(request.query);
  const cursor = cursorOf(request.query);
  const page = await sdk.data.list({
    table: 'group_memberships',
    where: { group_id: id },
    limit,
    ...(cursor ? { cursor } : {}),
  });
  return reply(200, {
    items: page.items.map((row) => ({ customer_id: String(row.customer_id) })),
    next_cursor: page.next_cursor,
  });
}

export async function addGroupMember(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const id = textParam(request.params, 'id');
  const body = bodyOf(request);
  onlyKeys(body, MEMBER_KEYS);
  if (typeof body.customer_id !== 'string' || body.customer_id === '') {
    throw fail('bad_input', 'customer_id is required');
  }
  const customerId = body.customer_id;

  try {
    await sdk.data.get({ table: 'customer_groups', id });
  } catch (error) {
    mapDataError(error);
  }

  try {
    await sdk.plugins.call({
      plugin: 'customers',
      service: 'get_customer',
      input: { customer_id: customerId },
    });
  } catch (error) {
    if (isCode(error, 'not_found')) throw fail('not_found', 'customer not found');
    throw error;
  }

  const current = await groupIdsOf(ctx, customerId);
  if (!current.includes(id) && current.length >= MAX_GROUPS_PER_CUSTOMER) {
    throw fail('conflict', 'customer already belongs to the maximum number of groups', { reason: 'group_limit' });
  }

  const result = await sdk.data.insert_if_absent({
    table: 'group_memberships',
    key: ['group_id', 'customer_id'],
    row: { group_id: id, customer_id: customerId },
  });
  if (result.inserted) {
    await sdk.audit.record({
      action: 'customer_group.member_added',
      target: id,
      details: { customer_id: customerId },
    });
  }
  await syncCustomerGroups(ctx, customerId);
  return reply(200, { added: true });
}

export async function removeGroupMember(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const id = textParam(request.params, 'id');
  const customerId = textParam(request.params, 'customer_id');
  const listed = await sdk.data.list({
    table: 'group_memberships',
    where: { group_id: id, customer_id: customerId },
    limit: 1,
  });
  const row = listed.items[0];
  await syncCustomerGroups(ctx, customerId, id);
  if (row) {
    await sdk.data.delete({ table: 'group_memberships', id: row.id });
    await sdk.audit.record({
      action: 'customer_group.member_removed',
      target: id,
      details: { customer_id: customerId },
    });
  }
  return reply(200, { removed: true });
}
