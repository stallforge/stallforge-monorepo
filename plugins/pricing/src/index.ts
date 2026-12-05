import type { Plain, PluginContext, PluginModule } from '#sdk';
import { parseMinor } from '#sdk/money';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

function textOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw fail('bad_input', `${label} must be a non-empty string`);
  return value.trim();
}

function amountOf(value: unknown): string {
  if (typeof value === 'number') throw fail('bad_input', 'amount must be a digit string of minor units, not a number');
  if (typeof value !== 'string') throw fail('bad_input', 'amount must be a digit string of minor units');
  try {
    parseMinor(value, 'amount');
  } catch {
    throw fail('bad_input', 'amount must be a digit string of minor units');
  }
  return value;
}

function positiveInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw fail('bad_input', `${label} must be a positive integer`);
  }
  return value;
}

type PriceLine = { variant_id: string; quantity: number };

function parseLines(raw: unknown): PriceLine[] {
  if (!Array.isArray(raw) || raw.length === 0) throw fail('bad_input', 'lines must be a non-empty array');
  return raw.map((item, index) => {
    const row = asRecord(item);
    if (row === null) throw fail('bad_input', `lines[${index}] must be an object`);
    return {
      variant_id: textOf(row.variant_id, `lines[${index}].variant_id`),
      quantity: positiveInt(row.quantity, `lines[${index}].quantity`),
    };
  });
}

async function findPrice(ctx: PluginContext, variantId: string, currency: string): Promise<Row | null> {
  const page = await ctx.sdk.data.list({
    table: 'prices',
    where: { variant_id: variantId, currency },
    limit: 1,
  });
  return (page.items[0] as Row | undefined) ?? null;
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async putPrice(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    const variantId = textOf(body.variant_id, 'variant_id');
    const currency = textOf(body.currency, 'currency');
    const amount = amountOf(body.amount);
    const includesTax = body.includes_tax === undefined ? false : body.includes_tax;
    if (typeof includesTax !== 'boolean') {
      throw fail('bad_input', 'includes_tax must be true or false');
    }

    const existing = await findPrice(ctx, variantId, currency);
    if (existing) {
      const updated = (await ctx.sdk.data.update({
        table: 'prices',
        id: String(existing.id),
        patch: { amount, includes_tax: includesTax },
        expected_version: existing.version,
      })) as Row;
      return { status: 200, body: updated };
    }

    const created = (await ctx.sdk.data.insert({
      table: 'prices',
      row: { variant_id: variantId, currency, amount, includes_tax: includesTax },
    })) as Row;
    return { status: 201, body: created };
  },

  async priceLines(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    const currency = textOf(body.currency, 'currency');
    const lines = parseLines(body.lines);
    const priced: Plain[] = [];
    for (const line of lines) {
      const price = await findPrice(ctx, line.variant_id, currency);
      if (price === null) {
        throw fail('not_found', `no price for variant ${line.variant_id} in ${currency}`, {
          variant_id: line.variant_id,
        });
      }
      priced.push({
        variant_id: line.variant_id,
        quantity: line.quantity,
        unit_price: String(price.amount),
        includes_tax: price.includes_tax === true,
      });
    }
    return { lines: priced };
  },
};
