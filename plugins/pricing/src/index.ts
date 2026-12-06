import type { Plain, PluginContext, PluginModule } from '#sdk';
import { exponentFor, parseMinor } from '#sdk/money';
import { checkQuantity, checkRuleShape, type QuantityRule } from './quantity.ts';
import { isInstant, OPEN_START, type PriceRow, pickPrice, windowIsValid } from './resolve.ts';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const MAX_MINOR = 9223372036854775807n;
const PRICE_FIELDS = [
  'variant_id',
  'currency',
  'amount',
  'market',
  'customer_group',
  'starts_at',
  'ends_at',
  'min_quantity',
  'includes_tax',
];

const fail = (code: string, message: string, details?: Record<string, Plain>, cause?: unknown) =>
  Object.assign(new Error(message, cause === undefined ? undefined : { cause }), {
    code,
    ...(details ? { details } : {}),
  });

function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

function text(row: Row, name: string): string {
  const value = row[name];
  if (typeof value !== 'string') throw fail('internal_error', `column ${name} is not text`);
  return value;
}

function whole(row: Row, name: string): number {
  const value = row[name];
  if (typeof value !== 'number') throw fail('internal_error', `column ${name} is not an integer`);
  return value;
}

function toPriceRow(row: Row): PriceRow {
  const ends = row.ends_at;
  return {
    id: String(row.id),
    variant_id: text(row, 'variant_id'),
    currency: text(row, 'currency'),
    market: text(row, 'market'),
    customer_group: text(row, 'customer_group'),
    starts_at: text(row, 'starts_at'),
    ends_at: typeof ends === 'string' ? ends : null,
    min_quantity: whole(row, 'min_quantity'),
    amount: text(row, 'amount'),
    includes_tax: row.includes_tax === true,
  };
}

/** Convert stored markers back for route and service callers. */
function presentPrice(row: Row): Plain {
  const price = toPriceRow(row);
  return {
    id: price.id,
    variant_id: price.variant_id,
    currency: price.currency,
    amount: price.amount,
    includes_tax: price.includes_tax,
    min_quantity: price.min_quantity,
    market: price.market === '' ? null : price.market,
    customer_group: price.customer_group === '' ? null : price.customer_group,
    starts_at: price.starts_at === OPEN_START ? null : price.starts_at,
    ends_at: price.ends_at,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function readPrices(ctx: PluginContext, variantId: string, currency: string): Promise<PriceRow[]> {
  const rows: PriceRow[] = [];
  let cursor: string | null = null;
  do {
    const page = await ctx.sdk.data.list({
      table: 'prices',
      where: { variant_id: variantId, currency },
      limit: 200,
      cursor,
    });
    for (const item of page.items) rows.push(toPriceRow(item as Row));
    cursor = page.next_cursor;
  } while (cursor !== null);
  return rows;
}

async function readRule(ctx: PluginContext, variantId: string): Promise<QuantityRule | null> {
  const page = await ctx.sdk.data.list({
    table: 'quantity_rules',
    where: { variant_id: variantId },
    limit: 1,
  });
  const found = page.items[0] as Row | undefined;
  if (found === undefined) return null;
  const max = found.max;
  return {
    min: whole(found, 'min'),
    max: typeof max === 'number' ? max : null,
    increment: whole(found, 'increment'),
  };
}

async function announcePriceChange(ctx: PluginContext, variantId: string, currency: string): Promise<void> {
  await ctx.sdk.events.emit('price.changed', { variant_id: variantId, currency });
}

function readAmount(value: unknown): string {
  if (typeof value !== 'string') throw fail('bad_input', 'amount must be a digit string of minor units');
  let amount: bigint;
  try {
    amount = parseMinor(value, 'amount');
  } catch (error) {
    throw fail('bad_input', 'amount must be a digit string of minor units', undefined, error);
  }
  if (amount > MAX_MINOR) throw fail('amount_out_of_range', 'amount is larger than the maximum');
  return amount.toString();
}

function readCurrency(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw fail('bad_input', 'currency must be a non-empty string');
  }
  const code = value.trim().toUpperCase();
  try {
    exponentFor(code);
  } catch (error) {
    throw fail('unknown_currency', `currency ${code} is not known`, undefined, error);
  }
  return code;
}

function readLabel(value: unknown, name: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > 64) throw fail('bad_input', `${name} must be a short string`);
  return value;
}

function readPriceBody(body: unknown) {
  const record = asRecord(body);
  if (record === null) throw fail('bad_input', 'a JSON object body is required');
  for (const key of Object.keys(record)) {
    if (!PRICE_FIELDS.includes(key)) throw fail('bad_input', `unknown field ${key}`);
  }
  if (typeof record.variant_id !== 'string' || record.variant_id.trim() === '') {
    throw fail('bad_input', 'variant_id must be a non-empty string');
  }
  const minQuantity = record.min_quantity === undefined ? 1 : record.min_quantity;
  if (typeof minQuantity !== 'number' || !Number.isSafeInteger(minQuantity) || minQuantity < 1) {
    throw fail('bad_input', 'min_quantity must be an integer of at least 1');
  }
  const startsAt = record.starts_at === undefined || record.starts_at === null ? OPEN_START : record.starts_at;
  const endsAt = record.ends_at === undefined ? null : record.ends_at;
  if (!isInstant(startsAt)) throw fail('bad_input', 'starts_at must be an ISO timestamp');
  if (endsAt !== null && !isInstant(endsAt)) throw fail('bad_input', 'ends_at must be an ISO timestamp or null');
  if (!windowIsValid(startsAt, endsAt as string | null)) {
    throw fail('bad_input', 'ends_at must be after starts_at');
  }
  const includesTax = record.includes_tax === undefined ? false : record.includes_tax;
  if (typeof includesTax !== 'boolean') throw fail('bad_input', 'includes_tax must be true or false');
  return {
    variant_id: record.variant_id.trim(),
    currency: readCurrency(record.currency),
    amount: readAmount(record.amount),
    market: readLabel(record.market, 'market'),
    customer_group: readLabel(record.customer_group, 'customer_group'),
    starts_at: startsAt as string,
    ends_at: endsAt as string | null,
    min_quantity: minQuantity,
    includes_tax: includesTax,
  };
}

type PriceLine = { variant_id: string; quantity: number };

function parseLines(raw: unknown): PriceLine[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 100) {
    throw fail('bad_input', 'lines must be a non-empty array of at most 100 entries');
  }
  return raw.map((item, index) => {
    const row = asRecord(item);
    if (row === null) throw fail('bad_input', `lines[${index}] must be an object`);
    if (typeof row.variant_id !== 'string' || row.variant_id.trim() === '') {
      throw fail('bad_input', `lines[${index}].variant_id must be a non-empty string`);
    }
    if (typeof row.quantity !== 'number' || !Number.isInteger(row.quantity) || row.quantity < 1) {
      throw fail('bad_input', `lines[${index}].quantity must be a positive integer`);
    }
    return { variant_id: row.variant_id.trim(), quantity: row.quantity };
  });
}

function optionalLabel(value: unknown, name: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw fail('bad_input', `${name} must be a string`);
  return value;
}

function mapDataError(error: unknown): never {
  const code = (error as { code?: string })?.code;
  if (code === 'conflict') throw fail('conflict', (error as Error).message ?? 'conflict');
  if (code === 'not_found') throw fail('not_found', (error as Error).message ?? 'not found');
  throw error;
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async putPrice(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const price = readPriceBody(request?.body);
    let row: Row;
    let inserted = true;
    try {
      const stored = await ctx.sdk.data.insert_if_absent({
        table: 'prices',
        key: ['variant_id', 'currency', 'market', 'customer_group', 'min_quantity', 'starts_at'],
        row: { ...price },
      });
      row = stored.row as Row;
      inserted = stored.inserted;
      if (!stored.inserted) {
        row = (await ctx.sdk.data.update({
          table: 'prices',
          id: String(row.id),
          patch: { amount: price.amount, ends_at: price.ends_at, includes_tax: price.includes_tax },
          expected_version: row.version,
        })) as Row;
      }
    } catch (error) {
      mapDataError(error);
    }
    await announcePriceChange(ctx, price.variant_id, price.currency);
    return { status: inserted ? 201 : 200, body: presentPrice(row) };
  },

  async listPrices(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const query = asRecord(request?.query) ?? {};
    const where: Record<string, string> = {};
    if (typeof query.variant_id === 'string' && query.variant_id !== '') {
      where.variant_id = query.variant_id;
    }
    if (typeof query.currency === 'string' && query.currency !== '') {
      where.currency = query.currency.toUpperCase();
    }
    const items: Plain[] = [];
    let cursor: string | null = null;
    do {
      const page = await ctx.sdk.data.list({
        table: 'prices',
        where,
        limit: 200,
        cursor,
      });
      for (const item of page.items) items.push(presentPrice(item as Row));
      cursor = page.next_cursor;
    } while (cursor !== null);
    return { status: 200, body: { items } };
  },

  async deletePrice(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params);
    const id = params && typeof params.id === 'string' ? params.id : '';
    if (id === '') throw fail('bad_input', 'id is required');
    let row: Row;
    try {
      row = (await ctx.sdk.data.get({ table: 'prices', id })) as Row;
      await ctx.sdk.data.delete({ table: 'prices', id });
    } catch (error) {
      mapDataError(error);
    }
    await announcePriceChange(ctx, text(row, 'variant_id'), text(row, 'currency'));
    return { status: 200, body: { deleted: true } };
  },

  async putQuantityRule(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params);
    const variantId = params && typeof params.variant_id === 'string' ? params.variant_id : '';
    const body = asRecord(request?.body);
    if (variantId === '' || body === null) throw fail('bad_input', 'variant_id and a body are required');
    for (const key of Object.keys(body)) {
      if (!['min', 'max', 'increment'].includes(key)) throw fail('bad_input', `unknown field ${key}`);
    }
    const rule = {
      min: body.min,
      max: body.max === undefined ? null : body.max,
      increment: body.increment === undefined ? 1 : body.increment,
    };
    if (typeof rule.min !== 'number' || typeof rule.increment !== 'number') {
      throw fail('bad_input', 'min and increment must be integers');
    }
    if (rule.max !== null && typeof rule.max !== 'number') throw fail('bad_input', 'max must be an integer or null');
    const broken = checkRuleShape({
      min: rule.min,
      max: rule.max as number | null,
      increment: rule.increment,
    });
    if (broken !== null) throw fail('bad_input', `${broken} breaks the quantity rule shape`, { field: broken });
    const stored = await ctx.sdk.data.insert_if_absent({
      table: 'quantity_rules',
      key: ['variant_id'],
      row: {
        variant_id: variantId,
        min: rule.min,
        max: rule.max,
        increment: rule.increment,
      },
    });
    if (!stored.inserted) {
      await ctx.sdk.data.update({
        table: 'quantity_rules',
        id: String(stored.row.id),
        patch: { min: rule.min, max: rule.max, increment: rule.increment },
        expected_version: stored.row.version,
      });
    }
    return {
      status: 200,
      body: { variant_id: variantId, min: rule.min, max: rule.max, increment: rule.increment },
    };
  },

  async getQuantityRule(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params);
    const variantId = params && typeof params.variant_id === 'string' ? params.variant_id : '';
    if (variantId === '') throw fail('bad_input', 'variant_id is required');
    const rule = await readRule(ctx, variantId);
    if (rule === null) throw fail('not_found', `no quantity rule for variant ${variantId}`, { variant_id: variantId });
    return { status: 200, body: { variant_id: variantId, ...rule } };
  },

  async priceLines(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    const currency = readCurrency(body.currency);
    const lines = parseLines(body.lines);
    const market = optionalLabel(body.market, 'market');
    const customerGroup = optionalLabel(body.customer_group, 'customer_group');
    const now = body.now === undefined || body.now === null ? new Date().toISOString() : body.now;
    if (!isInstant(now)) throw fail('bad_input', 'now must be an ISO timestamp');

    // Every quantity is checked before any price is read, so a broken line never reaches a lookup.
    for (const line of lines) {
      const verdict = checkQuantity(line.quantity, await readRule(ctx, line.variant_id));
      if (verdict !== null) {
        throw fail('bad_input', `variant ${line.variant_id} breaks the quantity rule ${verdict}`, {
          variant_id: line.variant_id,
          rule: verdict,
        });
      }
    }

    const priced: Plain[] = [];
    for (const line of lines) {
      const rows = await readPrices(ctx, line.variant_id, currency);
      const best = pickPrice(rows, {
        quantity: line.quantity,
        market,
        customer_group: customerGroup,
        now,
      });
      if (best === null) {
        throw fail('not_found', `no price for variant ${line.variant_id} in ${currency}`, {
          variant_id: line.variant_id,
          currency,
        });
      }
      priced.push({
        variant_id: line.variant_id,
        quantity: line.quantity,
        unit_price: best.amount,
        includes_tax: best.includes_tax,
        price_id: best.id,
      });
    }
    return { lines: priced };
  },
};
