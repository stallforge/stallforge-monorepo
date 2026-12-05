import type { Plain, PluginContext, PluginModule } from '#sdk';
import { calculateTax, DEFAULT_CLASS, isInstant, type TaxLineInput, type TaxRule } from './match.ts';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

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
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw fail('internal_error', `column ${name} is not an integer`);
  }
  return value;
}

function toRule(row: Row): TaxRule {
  const start = row.starts_at;
  const end = row.ends_at;
  const juris = row.jurisdiction;
  return {
    id: String(row.id),
    country: text(row, 'country'),
    region: text(row, 'region'),
    tax_class: text(row, 'tax_class'),
    rate_bps: whole(row, 'rate_bps'),
    name: text(row, 'name'),
    jurisdiction: typeof juris === 'string' ? juris : null,
    starts_at: typeof start === 'string' ? start : null,
    ends_at: typeof end === 'string' ? end : null,
    priority: whole(row, 'priority'),
    active: row.active === true,
  };
}

async function readRules(ctx: PluginContext, country: string): Promise<TaxRule[]> {
  const rules: TaxRule[] = [];
  let cursor: string | null = null;
  do {
    const page = await ctx.sdk.data.list({
      table: 'tax_rates',
      where: { country, active: true },
      limit: 200,
      cursor,
    });
    for (const item of page.items) rules.push(toRule(item as Row));
    cursor = page.next_cursor;
  } while (cursor !== null);
  return rules;
}

function readLines(value: unknown): TaxLineInput[] {
  if (!Array.isArray(value)) throw fail('bad_input', 'lines must be a list');
  return value.map((entry, index) => {
    const row = asRecord(entry);
    if (row === null || typeof row.line_id !== 'string' || typeof row.amount !== 'string') {
      throw fail('bad_input', `line ${index} needs line_id and amount`);
    }
    if (!/^[0-9]+$/.test(row.amount)) throw fail('bad_input', `line ${index} amount must be digits`);
    const taxClass = row.tax_class === undefined || row.tax_class === null ? null : row.tax_class;
    if (taxClass !== null && typeof taxClass !== 'string') {
      throw fail('bad_input', `line ${index} tax_class must be a string`);
    }
    const quantity = typeof row.quantity === 'number' ? row.quantity : 1;
    return { line_id: row.line_id, amount: row.amount, tax_class: taxClass, quantity };
  });
}

const CLASS_CODE = /^[a-z0-9-]{1,32}$/;
const COUNTRY = /^[A-Z]{2}$/;
const REGION = /^[A-Z0-9-]{1,10}$/;
const RATE_FIELDS = [
  'id',
  'country',
  'region',
  'tax_class',
  'rate_bps',
  'name',
  'jurisdiction',
  'starts_at',
  'ends_at',
  'priority',
  'active',
];

async function listAll(ctx: PluginContext, table: string): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string | null = null;
  do {
    const page = await ctx.sdk.data.list({ table, limit: 200, cursor });
    for (const item of page.items) rows.push(item as Row);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return rows;
}

async function ensureStandardClass(ctx: PluginContext): Promise<void> {
  // Seed on first data use. Activate runs before the Postgres data backend has declared
  // this plugin's tables, so seeding there refuses the plugin with "a table does not exist".
  await ctx.sdk.data.insert_if_absent({
    table: 'tax_classes',
    key: ['code'],
    row: { code: DEFAULT_CLASS, label: 'Standard' },
  });
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async calculate(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureStandardClass(ctx);
    const shipTo = asRecord(input.ship_to);
    if (shipTo === null || typeof shipTo.country !== 'string') {
      throw fail('bad_input', 'ship_to.country is required');
    }
    const region = shipTo.region;
    const destination = {
      country: shipTo.country.toUpperCase(),
      region: typeof region === 'string' && region !== '' ? region.toUpperCase() : null,
    };
    const lines = readLines(input.lines);
    if (input.shipping !== undefined && (typeof input.shipping !== 'string' || !/^[0-9]+$/.test(input.shipping))) {
      throw fail('bad_input', 'shipping must be a string of minor units');
    }
    const configured = await ctx.sdk.settings.get('shipping_tax_class');
    return calculateTax({
      destination,
      lines,
      shipping: typeof input.shipping === 'string' ? input.shipping : null,
      shippingTaxClass: typeof configured === 'string' && configured !== '' ? configured : DEFAULT_CLASS,
      rules: await readRules(ctx, destination.country),
      now: Date.now(),
    });
  },

  async record(_input: Record<string, Plain>) {
    return { recorded: true };
  },

  async putRate(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureStandardClass(ctx);
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'the body must be an object');
    for (const key of Object.keys(body)) {
      if (!RATE_FIELDS.includes(key)) throw fail('bad_input', `unknown field ${key}`);
    }

    const country = typeof body.country === 'string' ? body.country : '';
    if (!COUNTRY.test(country)) throw fail('bad_input', 'country must be two capital letters');
    const region = body.region === undefined || body.region === null ? '' : body.region;
    if (typeof region !== 'string' || (region !== '' && !REGION.test(region))) {
      throw fail('bad_input', 'region must be empty or an ISO 3166-2 style code in capitals');
    }
    const rate = body.rate_bps;
    if (typeof rate !== 'number' || !Number.isSafeInteger(rate) || rate < 0 || rate > 100000) {
      throw fail('bad_input', 'rate_bps must be an integer from 0 to 100000');
    }
    if (typeof body.name !== 'string' || body.name === '' || body.name.length > 100) {
      throw fail('bad_input', 'name is required and at most 100 characters');
    }
    const jurisdiction = body.jurisdiction === undefined || body.jurisdiction === null ? null : body.jurisdiction;
    if (jurisdiction !== null && (typeof jurisdiction !== 'string' || jurisdiction.length > 100)) {
      throw fail('bad_input', 'jurisdiction must be a short string or null');
    }
    const startsAt = body.starts_at === undefined ? null : body.starts_at;
    const endsAt = body.ends_at === undefined ? null : body.ends_at;
    if (startsAt !== null && !isInstant(startsAt)) {
      throw fail('bad_input', 'starts_at must be an ISO timestamp or null');
    }
    if (endsAt !== null && !isInstant(endsAt)) {
      throw fail('bad_input', 'ends_at must be an ISO timestamp or null');
    }
    if (startsAt !== null && endsAt !== null && Date.parse(String(endsAt)) <= Date.parse(String(startsAt))) {
      throw fail('bad_input', 'ends_at must be after starts_at');
    }
    const priority = body.priority === undefined ? 0 : body.priority;
    if (typeof priority !== 'number' || !Number.isSafeInteger(priority) || priority < 0 || priority > 1000) {
      throw fail('bad_input', 'priority must be an integer from 0 to 1000');
    }
    const active = body.active === undefined ? true : body.active;
    if (typeof active !== 'boolean') throw fail('bad_input', 'active must be true or false');
    const taxClass = body.tax_class === undefined ? DEFAULT_CLASS : body.tax_class;
    if (typeof taxClass !== 'string') throw fail('bad_input', 'tax_class must be a string');
    const known = await ctx.sdk.data.list({ table: 'tax_classes', where: { code: taxClass }, limit: 1 });
    if (known.items.length === 0) {
      throw fail('bad_input', `tax class ${taxClass} does not exist`, { tax_class: taxClass });
    }

    const row = {
      country,
      region,
      tax_class: taxClass,
      rate_bps: rate,
      name: body.name,
      jurisdiction,
      starts_at: startsAt,
      ends_at: endsAt,
      priority,
      active,
    };
    if (typeof body.id === 'string') {
      const current = (await ctx.sdk.data.get({ table: 'tax_rates', id: body.id })) as Row;
      const updated = (await ctx.sdk.data.update({
        table: 'tax_rates',
        id: current.id,
        patch: row,
        expected_version: current.version,
      })) as Row;
      return { status: 200, body: { id: updated.id, ...row } };
    }
    const created = (await ctx.sdk.data.insert({ table: 'tax_rates', row })) as Row;
    return { status: 201, body: { id: created.id, ...row } };
  },

  async listRates(_request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureStandardClass(ctx);
    const items = (await listAll(ctx, 'tax_rates')).map((row) => ({
      id: row.id,
      country: row.country,
      region: row.region,
      tax_class: row.tax_class,
      rate_bps: row.rate_bps,
      name: row.name,
      jurisdiction: row.jurisdiction ?? null,
      starts_at: row.starts_at ?? null,
      ends_at: row.ends_at ?? null,
      priority: row.priority,
      active: row.active === true,
    }));
    return { status: 200, body: { items } };
  },

  async deleteRate(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params);
    const id = params && typeof params.id === 'string' ? params.id : '';
    if (id === '') throw fail('bad_input', 'id is required');
    await ctx.sdk.data.delete({ table: 'tax_rates', id });
    return { status: 200, body: { deleted: true } };
  },

  async putClass(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureStandardClass(ctx);
    const body = asRecord(request?.body);
    if (body === null || typeof body.code !== 'string' || !CLASS_CODE.test(body.code)) {
      throw fail('bad_input', 'code must be 1 to 32 characters from a to z, digits and dashes');
    }
    if (typeof body.label !== 'string' || body.label === '' || body.label.length > 100) {
      throw fail('bad_input', 'label is required and at most 100 characters');
    }
    const stored = await ctx.sdk.data.insert_if_absent({
      table: 'tax_classes',
      key: ['code'],
      row: { code: body.code, label: body.label },
    });
    if (!stored.inserted) {
      await ctx.sdk.data.update({
        table: 'tax_classes',
        id: stored.row.id,
        patch: { label: body.label },
        expected_version: stored.row.version,
      });
    }
    return { status: stored.inserted ? 201 : 200, body: { code: body.code, label: body.label } };
  },

  async listClasses(_request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureStandardClass(ctx);
    const items = (await listAll(ctx, 'tax_classes'))
      .map((row) => ({ code: String(row.code), label: String(row.label) }))
      .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    return { status: 200, body: { items } };
  },

  async deleteClass(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    await ensureStandardClass(ctx);
    const params = asRecord(request?.params);
    const code = params && typeof params.code === 'string' ? params.code : '';
    if (code === DEFAULT_CLASS) {
      throw fail('conflict', 'the standard class cannot be deleted', { code });
    }
    const found = await ctx.sdk.data.list({ table: 'tax_classes', where: { code }, limit: 1 });
    const row = found.items[0] as Row | undefined;
    if (row === undefined) throw fail('not_found', `tax class ${code} does not exist`, { code });
    const used = await ctx.sdk.data.list({ table: 'tax_rates', where: { tax_class: code }, limit: 1 });
    if (used.items.length > 0) {
      throw fail('conflict', `tax class ${code} is used by a rate`, { code });
    }
    await ctx.sdk.data.delete({ table: 'tax_classes', id: row.id });
    return { status: 200, body: { deleted: true } };
  },
};
