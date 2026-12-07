import type { Plain, PluginContext } from '#sdk';
import { parseMinor } from '#sdk/money';
import type { TierRow } from './zones.ts';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, details });

function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

function amountOf(value: unknown, label: string): string {
  if (typeof value === 'number') {
    throw fail('bad_input', `${label} must be a digit string of minor units, not a number`);
  }
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(value)) {
    throw fail('bad_input', `${label} must be a digit string of minor units`);
  }
  try {
    parseMinor(value, label);
  } catch {
    throw fail('bad_input', `${label} must be a digit string of minor units`);
  }
  return value;
}

export type ValidatedTier = {
  min_weight_grams: number;
  max_weight_grams: number | null;
  amount: string;
};

export function validateTiers(raw: unknown): ValidatedTier[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 24) {
    throw fail('bad_input', 'tiers must be an array of 1 to 24 rows');
  }
  const tiers: ValidatedTier[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const row = asRecord(raw[index]);
    if (row === null) throw fail('bad_input', `tiers[${index}] must be an object`);
    const min = row.min_weight_grams;
    if (typeof min !== 'number' || !Number.isInteger(min) || min < 0) {
      throw fail('bad_input', `tiers[${index}].min_weight_grams must be a non-negative integer`);
    }
    let max: number | null;
    if (row.max_weight_grams === null || row.max_weight_grams === undefined) {
      max = null;
    } else if (typeof row.max_weight_grams === 'number' && Number.isInteger(row.max_weight_grams)) {
      max = row.max_weight_grams;
      if (max <= min) {
        throw fail('bad_input', `tiers[${index}].max_weight_grams must be greater than min_weight_grams`);
      }
    } else {
      throw fail('bad_input', `tiers[${index}].max_weight_grams must be an integer or null`);
    }
    tiers.push({
      min_weight_grams: min,
      max_weight_grams: max,
      amount: amountOf(row.amount, `tiers[${index}].amount`),
    });
  }
  const sorted = [...tiers].sort((a, b) => a.min_weight_grams - b.min_weight_grams);
  if (sorted[0].min_weight_grams !== 0) throw fail('bad_input', 'tiers[0].min_weight_grams must be 0');
  for (let index = 0; index < sorted.length; index += 1) {
    const tier = sorted[index];
    const isLast = index === sorted.length - 1;
    if (isLast) {
      if (tier.max_weight_grams !== null) {
        throw fail('bad_input', 'the last tier must have a null max_weight_grams');
      }
    } else if (tier.max_weight_grams === null) {
      throw fail('bad_input', 'only the last tier may have a null max_weight_grams');
    }
    if (index > 0) {
      const prev = sorted[index - 1];
      if (prev.min_weight_grams === tier.min_weight_grams) {
        throw fail('bad_input', 'tier minimums must be unique');
      }
      if (prev.max_weight_grams !== tier.min_weight_grams) {
        throw fail('bad_input', 'tiers must be contiguous with no gaps or overlaps');
      }
    }
  }
  return sorted;
}

async function announceZonesChanged(ctx: PluginContext, kind: string, id: string) {
  await ctx.sdk.events.emit('shipping.zones.changed', { kind, id });
}

async function listTiersForOption(ctx: PluginContext, optionId: string): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string | null = null;
  do {
    const page = await ctx.sdk.data.list({
      table: 'weight_tiers',
      where: { option_id: optionId },
      limit: 24,
      cursor,
    });
    for (const item of page.items) rows.push(item as Row);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return rows;
}

export async function putTiers(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request?.params) ?? {};
  const id = typeof params.id === 'string' ? params.id : '';
  if (id === '') throw fail('bad_input', 'id is required');
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  let option: Row;
  try {
    option = (await ctx.sdk.data.get({ table: 'options', id })) as Row;
  } catch (error) {
    if ((error as { code?: string })?.code === 'not_found') throw fail('not_found', `option ${id} was not found`);
    throw error;
  }
  if (String(option.type) !== 'weight_tier') {
    throw fail('bad_input', 'tiers are only valid on weight_tier options');
  }
  const tiers = validateTiers(body.tiers);
  const existing = await listTiersForOption(ctx, id);
  const operations = [
    ...existing.map((row) => ({ op: 'delete' as const, table: 'weight_tiers', id: String(row.id) })),
    ...tiers.map((tier) => ({
      op: 'insert' as const,
      table: 'weight_tiers',
      row: {
        option_id: id,
        min_weight_grams: tier.min_weight_grams,
        max_weight_grams: tier.max_weight_grams,
        amount: tier.amount,
      },
    })),
  ];
  await ctx.sdk.data.batch({ operations });
  await announceZonesChanged(ctx, 'option', id);
  return {
    status: 200,
    body: {
      items: tiers.map((tier) => ({
        option_id: id,
        min_weight_grams: tier.min_weight_grams,
        max_weight_grams: tier.max_weight_grams,
        amount: tier.amount,
      })),
    },
  };
}

export async function listTiers(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request?.params) ?? {};
  const id = typeof params.id === 'string' ? params.id : '';
  if (id === '') throw fail('bad_input', 'id is required');
  try {
    await ctx.sdk.data.get({ table: 'options', id });
  } catch (error) {
    if ((error as { code?: string })?.code === 'not_found') throw fail('not_found', `option ${id} was not found`);
    throw error;
  }
  const rows = await listTiersForOption(ctx, id);
  const items = rows
    .map((row) => ({
      id: String(row.id),
      option_id: String(row.option_id),
      min_weight_grams: Number(row.min_weight_grams),
      max_weight_grams:
        row.max_weight_grams === null || row.max_weight_grams === undefined ? null : Number(row.max_weight_grams),
      amount: String(row.amount),
    }))
    .sort((a, b) => a.min_weight_grams - b.min_weight_grams);
  return { status: 200, body: { items } };
}

export function toTierRow(row: Row): TierRow {
  return {
    option_id: String(row.option_id),
    min_weight_grams: Number(row.min_weight_grams),
    max_weight_grams:
      row.max_weight_grams === null || row.max_weight_grams === undefined ? null : Number(row.max_weight_grams),
    amount: String(row.amount),
  };
}
