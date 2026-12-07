import type { Plain, PluginContext, PluginModule } from '#sdk';
import { exponentFor } from '#sdk/money';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const TABLE = 'exchange_rates';
const SOURCE = 'manual';
const CURRENCY = /^[A-Z]{3}$/;
const DECIMAL = /^(0|[1-9][0-9]{0,11})(\.[0-9]{1,12})?$/;
const PUT_FIELDS = ['base', 'quote', 'rate', 'as_of'];

const fail = (code: string, message: string, details?: Record<string, Plain>, cause?: unknown) =>
  Object.assign(new Error(message, cause === undefined ? undefined : { cause }), {
    code,
    ...(details ? { details } : {}),
  });

function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

/** A rate day is a UTC calendar day. The store time zone is not applied. */
const today = (): string => new Date().toISOString().slice(0, 10);

function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Shape only. Reads must not check the ISO table, or an unknown pair would stop being not_found. */
function shapeOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || !CURRENCY.test(value)) {
    throw fail('bad_input', `${label} must be three capital letters`);
  }
  return value;
}

/** Writes only: the table holds rates for real currencies. */
function knownCurrency(value: unknown, label: string): string {
  const code = shapeOf(value, label);
  try {
    exponentFor(code);
  } catch (error) {
    throw fail('unknown_currency', `currency ${code} is not known`, { currency: code }, error);
  }
  return code;
}

const view = (row: Row) => ({
  id: row.id,
  base: String(row.base_currency),
  quote: String(row.quote_currency),
  rate: String(row.rate),
  as_of: String(row.as_of),
});

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async getRate(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const base = shapeOf(input.base, 'base');
    const quote = shapeOf(input.quote, 'quote');
    const date = input.date === undefined || input.date === null ? null : input.date;
    if (date !== null && !isDay(date)) throw fail('bad_input', 'date must be a calendar day as YYYY-MM-DD');
    if (base === quote) return { base, quote, rate: '1', as_of: date ?? today(), source: SOURCE };
    const found = await ctx.sdk.data.list({
      table: TABLE,
      where:
        date === null
          ? { base_currency: base, quote_currency: quote, as_of: { lte: today() } }
          : { base_currency: base, quote_currency: quote, as_of: date },
      order_by: { column: 'as_of', direction: 'desc' },
      limit: 1,
    });
    const row = found.items[0] as Row | undefined;
    if (row === undefined) throw fail('not_found', `there is no rate for ${base} to ${quote}`, { base, quote });
    return { base, quote, rate: String(row.rate), as_of: String(row.as_of), source: SOURCE };
  },

  async listRates(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const base = shapeOf(input.base, 'base');
    const latest = new Map<string, { quote: string; rate: string; as_of: string }>();
    let cursor: string | null = null;
    do {
      const page = await ctx.sdk.data.list({
        table: TABLE,
        where: { base_currency: base, as_of: { lte: today() } },
        order_by: { column: 'as_of', direction: 'desc' },
        limit: 200,
        cursor,
      });
      for (const item of page.items) {
        const row = item as Row;
        const quote = String(row.quote_currency);
        // Newest first, so the first row seen for a quote is its latest rate.
        if (!latest.has(quote)) latest.set(quote, { quote, rate: String(row.rate), as_of: String(row.as_of) });
      }
      cursor = page.next_cursor;
    } while (cursor !== null);
    return { rates: [...latest.values()].sort((a, b) => (a.quote < b.quote ? -1 : a.quote > b.quote ? 1 : 0)) };
  },

  async putRate(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'the body must be an object');
    for (const key of Object.keys(body)) {
      if (!PUT_FIELDS.includes(key)) throw fail('bad_input', `unknown field ${key}`);
    }
    const base = knownCurrency(body.base, 'base');
    const quote = knownCurrency(body.quote, 'quote');
    if (base === quote) throw fail('bad_input', 'base and quote must differ');
    const rate = body.rate;
    if (typeof rate !== 'string' || !DECIMAL.test(rate) || !/[1-9]/.test(rate)) {
      throw fail(
        'bad_input',
        'rate must be a decimal string above zero with at most 12 whole and 12 fractional digits',
        {
          reason: 'rate_must_be_positive',
        },
      );
    }
    const asOf = body.as_of === undefined || body.as_of === null ? today() : body.as_of;
    if (!isDay(asOf)) throw fail('bad_input', 'as_of must be a calendar day as YYYY-MM-DD');
    const stored = await ctx.sdk.data.insert_if_absent({
      table: TABLE,
      key: ['base_currency', 'quote_currency', 'as_of'],
      row: { base_currency: base, quote_currency: quote, rate, as_of: asOf },
    });
    if (!stored.inserted) {
      await ctx.sdk.data.update({
        table: TABLE,
        id: stored.row.id,
        patch: { rate },
        expected_version: stored.row.version,
      });
    }
    await ctx.sdk.audit.record({
      action: 'exchange_rates.put',
      target: stored.row.id,
      details: { base, quote, rate, as_of: asOf, created: stored.inserted },
    });
    return { status: stored.inserted ? 201 : 200, body: { id: stored.row.id, base, quote, rate, as_of: asOf } };
  },

  async listStoredRates(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const query = asRecord(request?.query) ?? {};
    const where: Record<string, string> = {};
    if (query.base !== undefined) where.base_currency = shapeOf(query.base, 'base');
    if (query.quote !== undefined) where.quote_currency = shapeOf(query.quote, 'quote');
    const limit = query.limit === undefined ? 50 : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw fail('bad_input', 'limit must be an integer from 1 to 200');
    }
    const page = await ctx.sdk.data.list({
      table: TABLE,
      where,
      order_by: { column: 'as_of', direction: 'desc' },
      limit,
      cursor: typeof query.cursor === 'string' ? query.cursor : null,
    });
    return { status: 200, body: { items: page.items.map((item) => view(item as Row)), next_cursor: page.next_cursor } };
  },

  async deleteRate(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const id = typeof params.id === 'string' ? params.id : '';
    if (id === '') throw fail('bad_input', 'id is required');
    const row = (await ctx.sdk.data.get({ table: TABLE, id })) as Row;
    await ctx.sdk.data.delete({ table: TABLE, id });
    await ctx.sdk.audit.record({
      action: 'exchange_rates.delete',
      target: id,
      details: { base: String(row.base_currency), quote: String(row.quote_currency), as_of: String(row.as_of) },
    });
    return { status: 200, body: { deleted: true } };
  },
};
