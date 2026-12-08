import type { Plain, PluginContext } from '#sdk';
import { actorOf, asRecord, fail, isCode, limitOf, listAll, nowIso, type Row, textOf } from './common.ts';
import { checkGate } from './gate.ts';
import { appendLedger } from './ledger.ts';

const NAME_RE = /^[a-z][a-z0-9-]{0,62}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const OPEN = ['received', 'blocked', 'pending'];
const STATUSES = new Set(['received', 'blocked', 'pending', 'completed']);

const COMPLETION_NOTE =
  'Completion covers rows linked to this customer id, and guest rows that match the email hash when the request carried one. Without a hash, guest orders placed with the same email and never claimed are not reached.';

export function hashOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !HASH_RE.test(value)) {
    throw fail('bad_input', 'email_hash must be 64 lowercase hex characters');
  }
  return value;
}

export function parseExpected(raw: unknown): { names: string[]; invalid: string[] } {
  const names = new Set<string>();
  const invalid: string[] = [];
  if (typeof raw !== 'string') return { names: [], invalid: [] };
  for (const part of raw.split(',')) {
    const name = part.trim().toLowerCase();
    if (name === '') continue;
    if (NAME_RE.test(name)) names.add(name);
    else invalid.push(name.slice(0, 40));
  }
  return { names: [...names].sort(), invalid };
}

async function expectedOf(ctx: PluginContext) {
  return parseExpected(await ctx.sdk.settings.get('expected_erasure_plugins'));
}

async function getRequestOrNull(ctx: PluginContext, id: string): Promise<Row | null> {
  try {
    return (await ctx.sdk.data.get({ table: 'erasure_requests', id })) as Row;
  } catch (error) {
    if (isCode(error, 'not_found')) return null;
    throw error;
  }
}

export async function viewOf(ctx: PluginContext, row: Row): Promise<Record<string, Plain>> {
  const expectedInfo = await expectedOf(ctx);
  const warnings: string[] = [];
  if (row.status === 'pending') {
    if (expectedInfo.invalid.length > 0) warnings.push('expected_erasure_plugins_invalid');
    else if (expectedInfo.names.length === 0) warnings.push('expected_erasure_plugins_empty');
  }

  let expected: string[];
  if (row.status === 'completed' && Array.isArray(row.completed_with)) {
    expected = row.completed_with.map((item) => String(item));
  } else {
    expected = expectedInfo.names;
  }

  const reports = await listAll(ctx, 'erasure_reports', { request_id: String(row.id) });
  const reported = [...new Set(reports.map((item) => String(item.plugin)))].sort();
  const missing = expected.filter((name) => !reported.includes(name));

  return {
    id: row.id,
    customer_id: row.customer_id,
    status: row.status,
    source: row.source,
    blocked_reason: row.blocked_reason,
    has_email_hash: typeof row.email_hash === 'string' && row.email_hash !== '',
    dispatched_at: row.dispatched_at,
    completed_at: row.completed_at,
    expected,
    reported,
    missing,
    warnings,
    completion_scope: row.completion_scope,
    completion_note: COMPLETION_NOTE,
  };
}

export async function receive(
  ctx: PluginContext,
  input: {
    customer_id: string;
    source: 'customer' | 'staff';
    source_requested_at: string;
    actor: string | null;
    email_hash: string | null;
  },
): Promise<{ row: Row; inserted: boolean }> {
  const result = await ctx.sdk.data.insert_if_absent({
    table: 'erasure_requests',
    key: ['customer_id', 'source_requested_at'],
    row: {
      customer_id: input.customer_id,
      source: input.source,
      source_requested_at: input.source_requested_at,
      status: 'received',
      blocked_reason: null,
      actor: input.actor,
      email_hash: input.email_hash,
      dispatched_at: null,
      completed_at: null,
      completed_with: null,
      completion_scope: 'customer_linked_rows',
    },
  });
  const row = result.row as Row;
  if (result.inserted) {
    await appendLedger(ctx, {
      kind: 'erasure_received',
      customer_id: input.customer_id,
      request_id: row.id,
      actor: input.actor,
      details: { source: input.source },
    });
  }
  await dispatch(ctx, row.id);
  return { row: (await getRequestOrNull(ctx, row.id)) ?? row, inserted: result.inserted };
}

export async function dispatch(ctx: PluginContext, requestId: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const row = await getRequestOrNull(ctx, requestId);
    if (row === null || (row.status !== 'received' && row.status !== 'blocked')) return;
    const customerId = String(row.customer_id);
    const gate = await checkGate(ctx, customerId);
    try {
      if (!gate.ok) {
        if (row.status !== 'blocked' || row.blocked_reason !== gate.reason) {
          await ctx.sdk.data.update({
            table: 'erasure_requests',
            id: requestId,
            expected_version: row.version,
            patch: { status: 'blocked', blocked_reason: gate.reason },
          });
          await appendLedger(ctx, {
            kind: 'erasure_blocked',
            customer_id: customerId,
            request_id: requestId,
            details: { reason: gate.reason },
          });
        }
        return;
      }
      const payload: Record<string, Plain> = { request_id: requestId, customer_id: customerId };
      if (typeof row.email_hash === 'string') payload.email_hash = row.email_hash;
      await ctx.sdk.events.emit('privacy.erasure_requested', payload);
      const fresh = (await getRequestOrNull(ctx, requestId)) ?? row;
      await ctx.sdk.data.update({
        table: 'erasure_requests',
        id: requestId,
        expected_version: fresh.version,
        patch: { status: 'pending', blocked_reason: null, dispatched_at: nowIso() },
      });
      await appendLedger(ctx, {
        kind: 'erasure_dispatched',
        customer_id: customerId,
        request_id: requestId,
      });
    } catch (error) {
      if (isCode(error, 'version_conflict', 'precondition_failed') && attempt < 2) continue;
      throw error;
    }
    await evaluate(ctx, requestId);
    return;
  }
}

export async function evaluate(ctx: PluginContext, requestId: string): Promise<{ status: string; warnings: string[] }> {
  const row = await getRequestOrNull(ctx, requestId);
  if (row === null) return { status: 'unknown', warnings: [] };
  if (row.status !== 'pending') return { status: String(row.status), warnings: [] };
  const expected = await expectedOf(ctx);
  if (expected.invalid.length > 0) return { status: 'pending', warnings: ['expected_erasure_plugins_invalid'] };
  if (expected.names.length === 0) return { status: 'pending', warnings: ['expected_erasure_plugins_empty'] };
  const reports = await listAll(ctx, 'erasure_reports', { request_id: requestId });
  const reported = new Set(reports.map((item) => String(item.plugin)));
  if (expected.names.some((name) => !reported.has(name))) return { status: 'pending', warnings: [] };
  try {
    await ctx.sdk.data.update({
      table: 'erasure_requests',
      id: requestId,
      expected_version: row.version,
      patch: {
        status: 'completed',
        completed_at: nowIso(),
        completed_with: expected.names,
        email_hash: null,
      },
    });
  } catch (error) {
    if (isCode(error, 'version_conflict', 'precondition_failed')) return evaluate(ctx, requestId);
    throw error;
  }
  await appendLedger(ctx, {
    kind: 'erasure_completed',
    customer_id: String(row.customer_id),
    request_id: requestId,
    details: { plugins: expected.names },
  });
  return { status: 'completed', warnings: [] };
}

async function forEachRequestPage(
  ctx: PluginContext,
  status: string,
  visit: (row: Row) => Promise<void>,
): Promise<number> {
  let count = 0;
  let cursor: string | null = null;
  do {
    const page = await ctx.sdk.data.list({
      table: 'erasure_requests',
      where: { status },
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    for (const item of page.items) {
      await visit(item as Row);
      count += 1;
    }
    cursor = page.next_cursor;
  } while (cursor !== null);
  return count;
}

export async function reconcile(ctx: PluginContext): Promise<{ dispatched: number; evaluated: number }> {
  let dispatched = 0;
  let evaluated = 0;
  for (const status of ['received', 'blocked'] as const) {
    dispatched += await forEachRequestPage(ctx, status, async (row) => {
      await dispatch(ctx, String(row.id));
    });
  }
  evaluated += await forEachRequestPage(ctx, 'pending', async (row) => {
    await evaluate(ctx, String(row.id));
  });
  return { dispatched, evaluated };
}

export async function onDeletionRequested(payload: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(payload) ?? {};
  const customerId = textOf(body.customer_id, 'customer_id');
  const requestedAt = textOf(body.requested_at, 'requested_at');
  const emailHash = hashOf(body.email_hash);
  const result = await receive(ctx, {
    customer_id: customerId,
    source: 'customer',
    source_requested_at: requestedAt,
    actor: `customer:${customerId}`,
    email_hash: emailHash,
  });
  return { request_id: result.row.id, status: result.row.status };
}

export async function onErasureCompleted(payload: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(payload) ?? {};
  const requestId = textOf(body.request_id, 'request_id');
  const pluginRaw = textOf(body.plugin, 'plugin').toLowerCase();
  if (!NAME_RE.test(pluginRaw)) throw fail('bad_input', 'plugin must be a valid plugin name');
  const existing = await getRequestOrNull(ctx, requestId);
  if (existing === null) return { ignored: true };
  const inserted = await ctx.sdk.data.insert_if_absent({
    table: 'erasure_reports',
    key: ['request_id', 'plugin'],
    row: { request_id: requestId, plugin: pluginRaw, reported_at: nowIso() },
  });
  if (inserted.inserted) {
    await appendLedger(ctx, {
      kind: 'erasure_plugin_reported',
      customer_id: String(existing.customer_id),
      request_id: requestId,
      details: { plugin: pluginRaw },
    });
  }
  await evaluate(ctx, requestId);
  return { recorded: inserted.inserted };
}

export async function onHousekeepingRun(_payload: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  return reconcile(ctx);
}

export async function reconcileErasureJob(_input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  return reconcile(ctx);
}

export async function requestErasure(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(request.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  for (const key of Object.keys(body)) {
    if (key !== 'customer_id' && key !== 'email_hash') {
      throw fail('bad_input', `body must not include ${key}`);
    }
  }
  const customerId = textOf(body.customer_id, 'customer_id');
  const emailHash = hashOf(body.email_hash);
  const open = await ctx.sdk.data.list({
    table: 'erasure_requests',
    where: { customer_id: customerId, status: { in: OPEN } },
    limit: 1,
  });
  if (open.items.length > 0) {
    const view = await viewOf(ctx, open.items[0] as Row);
    return { status: 200, body: { request: view, replayed: true } };
  }
  const result = await receive(ctx, {
    customer_id: customerId,
    source: 'staff',
    source_requested_at: nowIso(),
    actor: actorOf(request as Record<string, unknown>),
    email_hash: emailHash,
  });
  return {
    status: 202,
    body: { request_id: result.row.id, status: result.row.status, replayed: false },
  };
}

export async function listErasureRequests(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const query = asRecord(request.query) ?? {};
  const where: Record<string, string> = {};
  if (query.status !== undefined && query.status !== null && query.status !== '') {
    const status = textOf(query.status, 'status');
    if (!STATUSES.has(status)) throw fail('bad_input', 'status must be a known erasure status');
    where.status = status;
  }
  const limit = limitOf(query);
  const cursor = typeof query.cursor === 'string' && query.cursor !== '' ? query.cursor : undefined;
  const page = await ctx.sdk.data.list({
    table: 'erasure_requests',
    where,
    order_by: { column: 'id', direction: 'desc' },
    limit,
    ...(cursor ? { cursor } : {}),
  });
  const items = [];
  for (const item of page.items) {
    items.push(await viewOf(ctx, item as Row));
  }
  return { status: 200, body: { items, next_cursor: page.next_cursor } };
}

export async function getErasureRequest(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request.params) ?? {};
  const id = textOf(params.id, 'id');
  const row = await getRequestOrNull(ctx, id);
  if (row === null) throw fail('not_found', `erasure request ${id} was not found`);
  return { status: 200, body: await viewOf(ctx, row) };
}

export async function retryErasure(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request.params) ?? {};
  const id = textOf(params.id, 'id');
  const row = await getRequestOrNull(ctx, id);
  if (row === null) throw fail('not_found', `erasure request ${id} was not found`);
  if (row.status === 'received' || row.status === 'blocked') await dispatch(ctx, id);
  else if (row.status === 'pending') await evaluate(ctx, id);
  const fresh = (await getRequestOrNull(ctx, id)) ?? row;
  return { status: 200, body: await viewOf(ctx, fresh) };
}
