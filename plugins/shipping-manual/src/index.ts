import type { Plain, PluginContext, PluginModule } from '#sdk';
import { parseMinor } from '#sdk/money';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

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

function nonNegInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw fail('bad_input', `${label} must be a non-negative integer`);
  }
  return value;
}

function countriesOf(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw fail('bad_input', 'countries must be a non-empty array');
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw fail('bad_input', `countries[${index}] must be a non-empty string`);
    }
    return item.trim().toUpperCase();
  });
}

function countryList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string').map((item) => item.toUpperCase());
}

async function loadShipment(ctx: PluginContext, shipmentId: unknown): Promise<Row> {
  try {
    return (await ctx.sdk.data.get({ table: 'shipments', id: String(shipmentId) })) as Row;
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
    if (code === 'not_found') throw fail('not_found', `shipment ${String(shipmentId)} was not found`);
    throw error;
  }
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async putOption(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    const label = textOf(body.label, 'label');
    const amount = amountOf(body.amount);
    const currency = textOf(body.currency, 'currency').toUpperCase();
    const estimatedDays = nonNegInt(body.estimated_days, 'estimated_days');
    const countries = countriesOf(body.countries);
    const active = body.active !== false;

    const created = (await ctx.sdk.data.insert({
      table: 'options',
      row: {
        label,
        amount,
        currency,
        estimated_days: estimatedDays,
        countries,
        active,
      },
    })) as Row;
    return { status: 201, body: created };
  },

  async listRates(input: Record<string, unknown>, ctx: PluginContext) {
    const destination = asRecord(input.destination);
    if (destination === null) throw fail('bad_input', 'destination is required');
    const country = textOf(destination.country, 'destination.country').toUpperCase();

    const page = await ctx.sdk.data.list({
      table: 'options',
      where: { active: true },
      limit: 200,
    });

    const rates = (page.items as Row[])
      .filter((row) => countryList(row.countries).includes(country))
      .map((row) => ({
        rate_id: String(row.id),
        label: String(row.label),
        amount: String(row.amount),
        currency: String(row.currency),
        estimated_days: Number(row.estimated_days),
      }));

    return { rates };
  },

  async createShipment(input: Record<string, unknown>, ctx: PluginContext) {
    const orderId = textOf(input.order_id, 'order_id');
    const rateId = input.rate_id === undefined || input.rate_id === null ? null : String(input.rate_id);
    const created = (await ctx.sdk.data.insert({
      table: 'shipments',
      row: {
        order_id: orderId,
        rate_id: rateId,
        status: 'created',
        tracking_number: null,
        label_url: null,
      },
    })) as Row;
    return {
      shipment_id: created.id,
      status: 'created' as const,
      tracking_number: null,
      label_url: null,
    };
  },

  async cancelShipment(input: Record<string, unknown>, ctx: PluginContext) {
    const row = await loadShipment(ctx, input.shipment_id);
    if (row.status !== 'created') throw fail('conflict', 'the shipment already left');
    const next = (await ctx.sdk.data.update({
      table: 'shipments',
      id: row.id,
      patch: { status: 'canceled' },
      expected_version: row.version,
    })) as Row;
    return { status: String(next.status) };
  },

  async getTracking(input: Record<string, unknown>, ctx: PluginContext) {
    const row = await loadShipment(ctx, input.shipment_id);
    const status = String(row.status);
    return {
      status,
      events: [{ at: row.created_at, status: 'created', note: null }],
    };
  },
};
