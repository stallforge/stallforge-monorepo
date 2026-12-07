import type { Plain, PluginContext } from '#sdk';
import { asRecord, fail, normalizeCode, onlyKeys, type Row, textOf } from './apply.ts';
import { assertTimeZone, localToInstant } from './window.ts';

const TYPES = ['percentage', 'fixed', 'free_shipping'];
const TARGET_KINDS = ['product', 'collection', 'category'];
const MAX_TARGETS = 50;
const CREATE_KEYS = [
  'code',
  'label',
  'type',
  'value',
  'currency',
  'min_subtotal',
  'usage_limit',
  'max_per_customer',
  'starts_local',
  'ends_local',
  'targets',
  'active',
];
const UPDATE_KEYS = ['active', 'label', 'starts_local', 'ends_local', 'min_subtotal', 'max_per_customer'];

const codeOf = (error: unknown) => (error as { code?: string })?.code;

function digits(value: unknown, label: string, maxDigits = 18): string {
  if (typeof value !== 'string' || !new RegExp(`^[1-9][0-9]{0,${maxDigits - 1}}$`).test(value)) {
    throw fail('bad_input', `${label} must be a positive digit string of at most ${maxDigits} digits`, {
      field: label,
    });
  }
  return value;
}

function integerIn(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw fail('bad_input', `${label} must be an integer from ${min} to ${max}`, { field: label });
  }
  return value;
}

function labelOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > 200) {
    throw fail('bad_input', 'label must be 1 to 200 characters', { field: 'label' });
  }
  return value.trim();
}

function currencyOf(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) {
    throw fail('bad_input', 'currency must be a three-letter code in capitals', { field: 'currency' });
  }
  return value;
}

function valueFor(type: string, value: unknown): string {
  if (type === 'free_shipping') {
    if (value !== undefined) throw fail('bad_input', 'a free shipping code takes no value', { field: 'value' });
    return '0';
  }
  if (type === 'percentage') {
    const bps = typeof value === 'string' && /^[1-9][0-9]{0,4}$/.test(value) ? Number(value) : 0;
    if (bps < 1 || bps > 10000) {
      throw fail('bad_input', 'value must be basis points from 1 to 10000', { field: 'value' });
    }
    return value as string;
  }
  return digits(value, 'value');
}

function targetsOf(value: unknown, type: string): Array<{ kind: string; target_id: string }> {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_TARGETS) {
    throw fail('bad_input', `targets must be an array of at most ${MAX_TARGETS} entries`, { field: 'targets' });
  }
  if (type === 'free_shipping' && value.length > 0) {
    throw fail('bad_input', 'a free shipping code applies to shipping and takes no targets', { field: 'targets' });
  }
  return value.map((raw, index) => {
    const entry = asRecord(raw);
    if (entry === null) throw fail('bad_input', `targets[${index}] must be an object`);
    onlyKeys(entry, ['kind', 'target_id'], `targets[${index}]`);
    if (entry.kind === 'customer_group') {
      throw fail('bad_input', 'customer group targets are not available yet', {
        reason: 'customer_group_targets_unavailable',
      });
    }
    if (typeof entry.kind !== 'string' || !TARGET_KINDS.includes(entry.kind)) {
      throw fail('bad_input', `targets[${index}].kind must be product, collection or category`);
    }
    return { kind: entry.kind, target_id: textOf(entry.target_id, `targets[${index}].target_id`) };
  });
}

async function storeZone(ctx: PluginContext): Promise<string> {
  const setting = await ctx.sdk.settings.get('time_zone');
  return assertTimeZone(typeof setting === 'string' && setting !== '' ? setting : 'UTC');
}

/** Resolves start and end text in the store zone; the end must be after the start. */
async function windowOf(
  ctx: PluginContext,
  startsLocal: string | null,
  endsLocal: string | null,
): Promise<{ starts_at: string | null; ends_at: string | null; time_zone: string | null }> {
  if (startsLocal === null && endsLocal === null) return { starts_at: null, ends_at: null, time_zone: null };
  const zone = await storeZone(ctx);
  const startsAt = startsLocal === null ? null : localToInstant(startsLocal, zone).toISOString();
  const endsAt = endsLocal === null ? null : localToInstant(endsLocal, zone).toISOString();
  if (startsAt !== null && endsAt !== null && Date.parse(endsAt) <= Date.parse(startsAt)) {
    throw fail('bad_input', 'ends_local must be after starts_local', { field: 'ends_local' });
  }
  return { starts_at: startsAt, ends_at: endsAt, time_zone: zone };
}

function localText(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw fail('bad_input', `${label} must be a local date and time`, { field: label });
  return value;
}

async function targetsFor(ctx: PluginContext, codeId: string): Promise<Array<{ kind: string; target_id: string }>> {
  const rows = (await ctx.sdk.data.list({ table: 'code_targets', where: { code_id: codeId }, limit: 200 }))
    .items as Row[];
  return rows.map((row) => ({ kind: String(row.kind), target_id: String(row.target_id) }));
}

async function loadCode(ctx: PluginContext, id: string): Promise<Row> {
  try {
    return (await ctx.sdk.data.get({ table: 'codes', id })) as Row;
  } catch (error) {
    if (codeOf(error) === 'not_found') throw fail('not_found', `code ${id} was not found`);
    throw error;
  }
}

function idParam(request: Record<string, Plain>): string {
  return textOf(asRecord(request?.params)?.id, 'id');
}

export async function createCode(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, CREATE_KEYS, 'body');
  const code = normalizeCode(body.code);
  if (typeof body.type !== 'string' || !TYPES.includes(body.type)) {
    throw fail('bad_input', 'type must be percentage, fixed or free_shipping', { field: 'type' });
  }
  const type = body.type;
  const value = valueFor(type, body.value);
  const minSubtotal =
    body.min_subtotal === undefined || body.min_subtotal === null ? null : digits(body.min_subtotal, 'min_subtotal');
  const currency = body.currency === undefined || body.currency === null ? null : currencyOf(body.currency);
  if (currency === null && (type === 'fixed' || minSubtotal !== null)) {
    throw fail('bad_input', 'currency is required for a fixed code or a minimum subtotal', { field: 'currency' });
  }
  const usageLimit =
    body.usage_limit === undefined || body.usage_limit === null
      ? null
      : integerIn(body.usage_limit, 'usage_limit', 1, 1_000_000);
  const maxPerCustomer =
    body.max_per_customer === undefined || body.max_per_customer === null
      ? null
      : integerIn(body.max_per_customer, 'max_per_customer', 1, 100);
  const targets = targetsOf(body.targets, type);
  if (body.active !== undefined && typeof body.active !== 'boolean') {
    throw fail('bad_input', 'active must be true or false', { field: 'active' });
  }
  const active = body.active !== false;
  const startsLocal = localText(body.starts_local, 'starts_local');
  const endsLocal = localText(body.ends_local, 'ends_local');
  const window = await windowOf(ctx, startsLocal, endsLocal);

  let inserted: Row;
  try {
    inserted = (await ctx.sdk.data.insert({
      table: 'codes',
      row: {
        code,
        label: labelOf(body.label),
        type,
        value,
        currency,
        min_subtotal: minSubtotal,
        usage_limit: usageLimit,
        uses_remaining: usageLimit,
        max_per_customer: maxPerCustomer,
        starts_at: window.starts_at,
        ends_at: window.ends_at,
        starts_local: startsLocal,
        ends_local: endsLocal,
        time_zone: window.time_zone,
        active: false,
      },
    })) as Row;
  } catch (error) {
    if (codeOf(error) === 'conflict') throw fail('conflict', `code ${code} already exists`, { reason: 'code_exists' });
    throw error;
  }
  for (const target of targets) {
    await ctx.sdk.data.insert({ table: 'code_targets', row: { code_id: inserted.id, ...target } });
  }
  const row = active
    ? ((await ctx.sdk.data.update({
        table: 'codes',
        id: inserted.id,
        patch: { active: true },
        expected_version: inserted.version,
      })) as Row)
    : inserted;
  await ctx.sdk.audit.record({ action: 'promotions.code_created', target: row.id });
  return { status: 201, body: { ...row, targets } };
}

export async function updateCode(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const id = idParam(request);
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  for (const key of Object.keys(body)) {
    if (!UPDATE_KEYS.includes(key)) throw fail('bad_input', `${key} cannot be changed`, { field: key });
  }
  const current = await loadCode(ctx, id);
  const patch: Record<string, Plain> = {};
  if (body.active !== undefined) {
    if (typeof body.active !== 'boolean') throw fail('bad_input', 'active must be true or false', { field: 'active' });
    patch.active = body.active;
  }
  if (body.label !== undefined) patch.label = labelOf(body.label);
  if (body.min_subtotal !== undefined) {
    const minSubtotal = body.min_subtotal === null ? null : digits(body.min_subtotal, 'min_subtotal');
    if (minSubtotal !== null && typeof current.currency !== 'string') {
      throw fail('bad_input', 'a minimum subtotal needs a code with a currency', { field: 'min_subtotal' });
    }
    patch.min_subtotal = minSubtotal;
  }
  if (body.max_per_customer !== undefined) {
    patch.max_per_customer =
      body.max_per_customer === null ? null : integerIn(body.max_per_customer, 'max_per_customer', 1, 100);
  }
  if (body.starts_local !== undefined || body.ends_local !== undefined) {
    const startsLocal =
      body.starts_local === undefined
        ? typeof current.starts_local === 'string'
          ? current.starts_local
          : null
        : localText(body.starts_local, 'starts_local');
    const endsLocal =
      body.ends_local === undefined
        ? typeof current.ends_local === 'string'
          ? current.ends_local
          : null
        : localText(body.ends_local, 'ends_local');
    const window = await windowOf(ctx, startsLocal, endsLocal);
    Object.assign(patch, { ...window, starts_local: startsLocal, ends_local: endsLocal });
  }
  if (Object.keys(patch).length === 0) throw fail('bad_input', 'body must change at least one field');
  const updated = (await ctx.sdk.data.update({
    table: 'codes',
    id,
    patch,
    expected_version: current.version,
  })) as Row;
  await ctx.sdk.audit.record({ action: 'promotions.code_updated', target: id });
  return { status: 200, body: updated };
}

export async function deleteCode(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const id = idParam(request);
  const current = await loadCode(ctx, id);
  const updated = (await ctx.sdk.data.update({
    table: 'codes',
    id,
    patch: { active: false },
    expected_version: current.version,
  })) as Row;
  await ctx.sdk.audit.record({ action: 'promotions.code_deleted', target: id });
  return { status: 200, body: updated };
}

export async function listCodes(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const query = asRecord(request?.query) ?? {};
  let limit = 50;
  if (query.limit !== undefined) {
    limit = typeof query.limit === 'string' && /^[0-9]{1,3}$/.test(query.limit) ? Number(query.limit) : 0;
    if (limit < 1 || limit > 200) throw fail('bad_input', 'limit must be from 1 to 200', { field: 'limit' });
  }
  const input: Parameters<PluginContext['sdk']['data']['list']>[0] = { table: 'codes', limit };
  if (query.active !== undefined) {
    if (query.active !== 'true' && query.active !== 'false') {
      throw fail('bad_input', 'active must be true or false', { field: 'active' });
    }
    input.where = { active: query.active === 'true' };
  }
  if (typeof query.cursor === 'string' && query.cursor !== '') input.cursor = query.cursor;
  const page = await ctx.sdk.data.list(input);
  return { status: 200, body: { items: page.items as Row[], next_cursor: page.next_cursor ?? null } };
}

export async function getCode(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const id = idParam(request);
  const row = await loadCode(ctx, id);
  return { status: 200, body: { ...row, targets: await targetsFor(ctx, id) } };
}
