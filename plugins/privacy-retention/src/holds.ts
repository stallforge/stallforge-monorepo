import type { Plain, PluginContext } from '#sdk';
import { actorOf, asRecord, fail, isCode, limitOf, nowIso, type Row, textOf } from './common.ts';
import { appendLedger } from './ledger.ts';

const CASE_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;

function caseRefOf(value: unknown): string {
  const text = textOf(value, 'case_ref');
  if (text.length > 100 || !CASE_RE.test(text)) {
    throw fail('bad_input', 'case_ref must match the allowed reference pattern');
  }
  return text;
}

export async function placeLegalHold(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(request.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  for (const key of Object.keys(body)) {
    if (key !== 'customer_id' && key !== 'case_ref') {
      throw fail('bad_input', `body must not include ${key}`);
    }
  }
  const customerId = textOf(body.customer_id, 'customer_id');
  const caseRef = caseRefOf(body.case_ref);
  const active = await ctx.sdk.data.list({
    table: 'legal_holds',
    where: { customer_id: customerId, active: true },
    limit: 100,
  });
  const existing = active.items.find((item) => String((item as Row).case_ref) === caseRef);
  if (existing) {
    return { status: 200, body: { ...(existing as Row), replayed: true } };
  }
  const row = (await ctx.sdk.data.insert({
    table: 'legal_holds',
    row: {
      customer_id: customerId,
      case_ref: caseRef,
      placed_by: actorOf(request as Record<string, unknown>),
      active: true,
      released_at: null,
      released_by: null,
    },
  })) as Row;
  await appendLedger(ctx, {
    kind: 'hold_placed',
    customer_id: customerId,
    actor: actorOf(request as Record<string, unknown>),
    details: { case_ref: caseRef },
  });
  return { status: 201, body: row };
}

export async function releaseLegalHold(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request.params) ?? {};
  const id = textOf(params.id, 'id');
  let row: Row;
  try {
    row = (await ctx.sdk.data.get({ table: 'legal_holds', id })) as Row;
  } catch (error) {
    if (isCode(error, 'not_found')) throw fail('not_found', `legal hold ${id} was not found`);
    throw error;
  }
  if (row.active === false) return { status: 200, body: row };
  const actor = actorOf(request as Record<string, unknown>);
  const updated = (await ctx.sdk.data.update({
    table: 'legal_holds',
    id,
    expected_version: row.version,
    patch: { active: false, released_at: nowIso(), released_by: actor },
  })) as Row;
  await appendLedger(ctx, {
    kind: 'hold_released',
    customer_id: String(row.customer_id),
    actor,
    details: { case_ref: String(row.case_ref) },
  });
  return { status: 200, body: updated };
}

export async function listLegalHolds(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const query = asRecord(request.query) ?? {};
  const where: Record<string, string | boolean> = {};
  if (query.customer_id !== undefined && query.customer_id !== null && query.customer_id !== '') {
    where.customer_id = textOf(query.customer_id, 'customer_id');
  }
  if (query.active === 'true') where.active = true;
  if (query.active === 'false') where.active = false;
  const limit = limitOf(query);
  const cursor = typeof query.cursor === 'string' && query.cursor !== '' ? query.cursor : undefined;
  const page = await ctx.sdk.data.list({
    table: 'legal_holds',
    where,
    order_by: { column: 'id', direction: 'desc' },
    limit,
    ...(cursor ? { cursor } : {}),
  });
  return {
    status: 200,
    body: { items: page.items as Plain[], next_cursor: page.next_cursor },
  };
}
