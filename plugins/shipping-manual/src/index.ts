import type { Plain, PluginContext, PluginModule } from '#sdk';
import { parseMinor } from '#sdk/money';
import { listTiers, putTiers, toTierRow } from './tiers.ts';
import { type CartMoney, listRatesFor, type OptionRow, type OptionType, type TierRow, type ZoneRow } from './zones.ts';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, details });

const COUNTRY = /^[A-Z]{2}$/;
const OPTION_TYPES = new Set<OptionType>(['flat', 'free_over', 'pickup', 'weight_tier']);
const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

async function announceZonesChanged(ctx: PluginContext, kind: string, id: string) {
  await ctx.sdk.events.emit('shipping.zones.changed', { kind, id });
}

function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

function textOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw fail('bad_input', `${label} must be a non-empty string`);
  return value.trim();
}

function amountOf(value: unknown, label = 'amount'): string {
  if (typeof value === 'number')
    throw fail('bad_input', `${label} must be a digit string of minor units, not a number`);
  if (typeof value !== 'string') throw fail('bad_input', `${label} must be a digit string of minor units`);
  try {
    parseMinor(value, label);
  } catch {
    throw fail('bad_input', `${label} must be a digit string of minor units`);
  }
  return value;
}

function nonNegInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw fail('bad_input', `${label} must be a non-negative integer`);
  }
  return value;
}

function nullableNonNegInt(value: unknown, label: string): number | null {
  if (value === null || value === undefined) return null;
  return nonNegInt(value, label);
}

function countriesOf(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw fail('bad_input', 'countries must be a non-empty array');
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw fail('bad_input', `countries[${index}] must be a non-empty string`);
    }
    const code = item.trim().toUpperCase();
    if (!COUNTRY.test(code)) throw fail('bad_input', `countries[${index}] must be two capital letters`);
    return code;
  });
}

function regionsOf(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw fail('bad_input', 'regions must be an array');
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw fail('bad_input', `regions[${index}] must be a non-empty string`);
    }
    return item.trim().toUpperCase();
  });
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string').map((item) => item.toUpperCase());
}

async function listAll(
  ctx: PluginContext,
  table: string,
  where: Record<string, string | number | boolean> = {},
): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string | null = null;
  do {
    const page = await ctx.sdk.data.list({
      table,
      ...(Object.keys(where).length > 0 ? { where } : {}),
      limit: 200,
      cursor,
    });
    for (const item of page.items) rows.push(item as Row);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return rows;
}

function toZone(row: Row): ZoneRow {
  return {
    id: String(row.id),
    name: String(row.name),
    countries: stringList(row.countries),
    regions: stringList(row.regions),
    active: row.active === true,
  };
}

function toOption(row: Row): OptionRow {
  const type = String(row.type) as OptionType;
  return {
    id: String(row.id),
    zone_id: String(row.zone_id),
    type,
    label: String(row.label),
    amount: String(row.amount),
    currency: String(row.currency),
    estimated_days: row.estimated_days === null || row.estimated_days === undefined ? null : Number(row.estimated_days),
    tax_class: String(row.tax_class ?? 'standard'),
    threshold: row.threshold === null || row.threshold === undefined ? null : String(row.threshold),
    location_id: row.location_id === null || row.location_id === undefined ? null : String(row.location_id),
    sort: Number(row.sort ?? 0),
    active: row.active === true,
  };
}

/**
 * Cart money for free-over thresholds. Uses the contract order_id as the cart id.
 * When the cart is missing, thresholds are skipped (SDK has no plugin logger yet).
 */
export async function readCartMoney(ctx: PluginContext, orderId: string): Promise<CartMoney | null> {
  try {
    const result = (await ctx.sdk.plugins.call({
      plugin: 'cart',
      service: 'subtotal',
      input: { cart_id: orderId },
    })) as { subtotal?: unknown; currency?: unknown };
    if (typeof result.subtotal !== 'string' || typeof result.currency !== 'string') return null;
    return { subtotal: result.subtotal, currency: result.currency };
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
    // not_found: unknown cart. unknown_plugin: cart not loaded (shipping-only tests).
    if (code === 'not_found' || code === 'unknown_plugin') return null;
    throw error;
  }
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

function parseOptionBody(body: Record<string, Plain>): {
  zone_id: string;
  type: OptionType;
  label: string;
  amount: string;
  currency: string;
  estimated_days: number | null;
  tax_class: string;
  threshold: string | null;
  location_id: string | null;
  sort: number;
  active: boolean;
} {
  const zoneId = textOf(body.zone_id, 'zone_id');
  const typeRaw = textOf(body.type, 'type');
  if (!OPTION_TYPES.has(typeRaw as OptionType)) {
    throw fail('bad_input', 'type must be flat, free_over, pickup or weight_tier');
  }
  const type = typeRaw as OptionType;
  const label = textOf(body.label, 'label');
  const currency = textOf(body.currency, 'currency').toUpperCase();
  const estimatedDays = nullableNonNegInt(body.estimated_days, 'estimated_days');
  const taxClass =
    body.tax_class === undefined || body.tax_class === null || body.tax_class === ''
      ? 'standard'
      : textOf(body.tax_class, 'tax_class');
  const sort = body.sort === undefined || body.sort === null ? 0 : nonNegInt(body.sort, 'sort');
  const active = body.active !== false;

  if (body.threshold !== undefined && body.threshold !== null && type !== 'free_over') {
    throw fail('bad_input', 'threshold is only valid on free_over options');
  }

  let amount: string;
  let threshold: string | null = null;
  let locationId: string | null = null;

  if (type === 'pickup') {
    locationId = textOf(body.location_id, 'location_id');
    amount = body.amount === undefined || body.amount === null ? '0' : amountOf(body.amount);
    if (amount !== '0') throw fail('bad_input', 'pickup amount must be 0');
  } else if (type === 'weight_tier') {
    if (body.location_id !== undefined && body.location_id !== null) {
      throw fail('bad_input', 'location_id is only valid on pickup options');
    }
    amount = body.amount === undefined || body.amount === null ? '0' : amountOf(body.amount);
    if (amount !== '0') throw fail('bad_input', 'weight_tier amount must be 0; prices live in the tiers');
  } else if (type === 'free_over') {
    amount = amountOf(body.amount);
    threshold = amountOf(body.threshold, 'threshold');
  } else {
    amount = amountOf(body.amount);
  }

  return {
    zone_id: zoneId,
    type,
    label,
    amount,
    currency,
    estimated_days: estimatedDays,
    tax_class: taxClass,
    threshold,
    location_id: locationId,
    sort,
    active,
  };
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async putZone(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    const name = textOf(body.name, 'name');
    const countries = countriesOf(body.countries);
    const regions = regionsOf(body.regions);
    const active = body.active !== false;
    const row = { name, countries, regions, active };
    if (typeof body.id === 'string' && body.id.trim() !== '') {
      const current = (await ctx.sdk.data.get({ table: 'zones', id: body.id })) as Row;
      const updated = (await ctx.sdk.data.update({
        table: 'zones',
        id: current.id,
        patch: row,
        expected_version: current.version,
      })) as Row;
      await announceZonesChanged(ctx, 'zone', String(updated.id));
      return { status: 200, body: updated };
    }
    const created = (await ctx.sdk.data.insert({ table: 'zones', row })) as Row;
    await announceZonesChanged(ctx, 'zone', String(created.id));
    return { status: 201, body: created };
  },

  async listZones(_request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const items = (await listAll(ctx, 'zones', {})).map((row) => ({
      id: row.id,
      name: row.name,
      countries: row.countries,
      regions: row.regions,
      active: row.active === true,
    }));
    return { status: 200, body: { items } };
  },

  async deleteZone(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params);
    const id = params && typeof params.id === 'string' ? params.id : '';
    if (id === '') throw fail('bad_input', 'id is required');
    await ctx.sdk.data.get({ table: 'zones', id });
    const options = await listAll(ctx, 'options', { zone_id: id });
    const tierDeletes: Array<{ op: 'delete'; table: string; id: string }> = [];
    for (const option of options) {
      for (const tier of await listAll(ctx, 'weight_tiers', { option_id: String(option.id) })) {
        tierDeletes.push({ op: 'delete', table: 'weight_tiers', id: tier.id });
      }
    }
    const operations = [
      ...tierDeletes,
      ...options.map((row) => ({ op: 'delete' as const, table: 'options', id: row.id })),
      { op: 'delete' as const, table: 'zones', id },
    ];
    if (operations.length === 1) {
      await ctx.sdk.data.delete({ table: 'zones', id });
    } else {
      await ctx.sdk.data.batch({ operations });
    }
    await announceZonesChanged(ctx, 'zone', id);
    return { status: 200, body: { deleted: true } };
  },

  async putOption(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    const parsed = parseOptionBody(body);
    await ctx.sdk.data.get({ table: 'zones', id: parsed.zone_id });
    if (typeof body.id === 'string' && body.id.trim() !== '') {
      const current = (await ctx.sdk.data.get({ table: 'options', id: body.id })) as Row;
      const updated = (await ctx.sdk.data.update({
        table: 'options',
        id: current.id,
        patch: parsed,
        expected_version: current.version,
      })) as Row;
      await announceZonesChanged(ctx, 'option', String(updated.id));
      return { status: 200, body: updated };
    }
    const created = (await ctx.sdk.data.insert({ table: 'options', row: parsed })) as Row;
    await announceZonesChanged(ctx, 'option', String(created.id));
    return { status: 201, body: created };
  },

  async listOptions(_request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const items = (await listAll(ctx, 'options', {})).map((row) => toOption(row));
    return { status: 200, body: { items } };
  },

  async deleteOption(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params);
    const id = params && typeof params.id === 'string' ? params.id : '';
    if (id === '') throw fail('bad_input', 'id is required');
    const tiers = await listAll(ctx, 'weight_tiers', { option_id: id });
    const operations = [
      ...tiers.map((row) => ({ op: 'delete' as const, table: 'weight_tiers', id: row.id })),
      { op: 'delete' as const, table: 'options', id },
    ];
    if (operations.length === 1) {
      await ctx.sdk.data.delete({ table: 'options', id });
    } else {
      await ctx.sdk.data.batch({ operations });
    }
    await announceZonesChanged(ctx, 'option', id);
    return { status: 200, body: { deleted: true } };
  },

  putTiers,
  listTiers,

  async listStoreRegions(_request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const codes = new Set<string>();
    for (const zone of await listAll(ctx, 'zones', { active: true })) {
      const countries = Array.isArray(zone.countries) ? zone.countries : [];
      for (const raw of countries) {
        const code = String(raw).toUpperCase();
        if (COUNTRY.test(code)) codes.add(code);
      }
    }
    const items = [...codes].sort().map((code) => ({
      code,
      name: regionNames.of(code) ?? code,
    }));
    return { status: 200, body: { items } };
  },

  async listRates(input: Record<string, unknown>, ctx: PluginContext) {
    const destination = asRecord(input.destination);
    if (destination === null) throw fail('bad_input', 'destination is required');
    const country = textOf(destination.country, 'destination.country').toUpperCase();
    if (!COUNTRY.test(country)) throw fail('bad_input', 'destination.country must be two capital letters');
    const region =
      destination.region === null || destination.region === undefined || destination.region === ''
        ? null
        : String(destination.region);

    const orderId = typeof input.order_id === 'string' ? input.order_id : '';
    const cart = orderId === '' ? null : await readCartMoney(ctx, orderId);

    let weight = 0;
    if (Array.isArray(input.parcels)) {
      for (const [index, parcel] of input.parcels.entries()) {
        const row = asRecord(parcel);
        if (row === null) throw fail('bad_input', `parcels[${index}] must be an object`);
        weight += nonNegInt(row.weight_grams, `parcels[${index}].weight_grams`);
      }
    }

    const zones = (await listAll(ctx, 'zones', { active: true })).map(toZone);
    const options = (await listAll(ctx, 'options', { active: true })).map(toOption);
    const tiersByOption = new Map<string, TierRow[]>();
    for (const row of await listAll(ctx, 'weight_tiers', {})) {
      const tier = toTierRow(row);
      const bucket = tiersByOption.get(tier.option_id) ?? [];
      bucket.push(tier);
      tiersByOption.set(tier.option_id, bucket);
    }
    const rates = listRatesFor(zones, options, { country, region }, cart, weight, tiersByOption);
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
