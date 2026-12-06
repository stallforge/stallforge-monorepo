import type { Plain, PluginContext, PluginModule } from '#sdk';
import { type NormalizedAddress, validateAddress } from './address.ts';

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

function optionalText(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw fail('bad_input', `${label} must be a string`);
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function onlyKeys(body: Record<string, Plain>, allowed: string[], label: string): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw fail('bad_input', `${label} must not include ${key}`);
  }
}

function mapDataError(error: unknown): never {
  const code = (error as { code?: string })?.code;
  if (code === 'conflict') throw fail('conflict', (error as Error).message ?? 'conflict');
  if (code === 'not_found') throw fail('not_found', (error as Error).message ?? 'not found');
  throw error;
}

const EMAIL_RE = /^[^@]+@[^@]+$/;

function emailOf(value: unknown): string {
  const raw = textOf(value, 'email').toLowerCase();
  if (raw.length < 3 || raw.length > 254) throw fail('bad_input', 'email must be 3 to 254 characters');
  if (!EMAIL_RE.test(raw) || raw.split('@').length !== 2) {
    throw fail('bad_input', 'email must contain exactly one at-sign');
  }
  return raw;
}

type Where = Record<string, string | number | boolean | null>;

async function listAll(ctx: PluginContext, table: string, where: Where = {}): Promise<Row[]> {
  const items: Row[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await ctx.sdk.data.list({
      table,
      where,
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    items.push(...(page.items as Row[]));
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  return items;
}

async function loadCustomer(ctx: PluginContext, id: string): Promise<Row> {
  try {
    return (await ctx.sdk.data.get({ table: 'customers', id })) as Row;
  } catch (error) {
    if ((error as { code?: string })?.code === 'not_found') {
      throw fail('not_found', `customer ${id} was not found`);
    }
    throw error;
  }
}

function addressPayload(address: NormalizedAddress, formatted: string, customerId: string): Record<string, Plain> {
  return {
    customer_id: customerId,
    first_name: address.first_name,
    last_name: address.last_name,
    company: address.company,
    line1: address.line1,
    line2: address.line2,
    city: address.city,
    region: address.region,
    postal_code: address.postal_code,
    country: address.country,
    phone: address.phone,
    formatted,
  };
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async createCustomer(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    onlyKeys(body, ['email', 'first_name', 'last_name', 'phone', 'status'], 'body');
    const email = emailOf(body.email);
    const first_name = optionalText(body.first_name, 'first_name');
    const last_name = optionalText(body.last_name, 'last_name');
    const phone = optionalText(body.phone, 'phone');
    const status = body.status === undefined || body.status === null ? 'active' : textOf(body.status, 'status');
    let row: Row;
    try {
      row = (await ctx.sdk.data.insert({
        table: 'customers',
        row: { email, first_name, last_name, phone, status },
      })) as Row;
    } catch (error) {
      mapDataError(error);
    }
    return { status: 201, body: row };
  },

  async listCustomers(_request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const items = await listAll(ctx, 'customers');
    return { status: 200, body: { items, next_cursor: null } };
  },

  async getCustomer(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const id = textOf(params.id, 'id');
    const row = await loadCustomer(ctx, id);
    return { status: 200, body: row };
  },

  async updateCustomer(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const id = textOf(params.id, 'id');
    const existing = await loadCustomer(ctx, id);
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    onlyKeys(body, ['email', 'first_name', 'last_name', 'phone', 'status'], 'body');
    const patch: Record<string, Plain> = {};
    if (body.email !== undefined) patch.email = emailOf(body.email);
    if (body.first_name !== undefined) patch.first_name = optionalText(body.first_name, 'first_name');
    if (body.last_name !== undefined) patch.last_name = optionalText(body.last_name, 'last_name');
    if (body.phone !== undefined) patch.phone = optionalText(body.phone, 'phone');
    if (body.status !== undefined) patch.status = textOf(body.status, 'status');
    let row: Row;
    try {
      row = (await ctx.sdk.data.update({
        table: 'customers',
        id,
        expected_version: existing.version,
        patch,
      })) as Row;
    } catch (error) {
      mapDataError(error);
    }
    return { status: 200, body: row };
  },

  async deleteCustomer(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const id = textOf(params.id, 'id');
    await loadCustomer(ctx, id);
    const addresses = await listAll(ctx, 'addresses', { customer_id: id });
    const operations: Array<{ op: 'delete'; table: string; id: string }> = addresses.map((row) => ({
      op: 'delete',
      table: 'addresses',
      id: String(row.id),
    }));
    operations.push({ op: 'delete', table: 'customers', id });
    try {
      await ctx.sdk.data.batch({ operations });
    } catch (error) {
      mapDataError(error);
    }
    return { status: 200, body: { deleted: true } };
  },

  async createAddress(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const customerId = textOf(params.id, 'id');
    await loadCustomer(ctx, customerId);
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    const { address, formatted } = validateAddress(body);
    let row: Row;
    try {
      row = (await ctx.sdk.data.insert({
        table: 'addresses',
        row: addressPayload(address, formatted, customerId),
      })) as Row;
    } catch (error) {
      mapDataError(error);
    }
    return { status: 201, body: row };
  },

  async listAddresses(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const customerId = textOf(params.id, 'id');
    await loadCustomer(ctx, customerId);
    const items = await listAll(ctx, 'addresses', { customer_id: customerId });
    return { status: 200, body: { items, next_cursor: null } };
  },

  async updateAddress(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const customerId = textOf(params.id, 'id');
    const addressId = textOf(params.addressId, 'addressId');
    await loadCustomer(ctx, customerId);
    let existing: Row;
    try {
      existing = (await ctx.sdk.data.get({ table: 'addresses', id: addressId })) as Row;
    } catch (error) {
      if ((error as { code?: string })?.code === 'not_found') {
        throw fail('not_found', `address ${addressId} was not found`);
      }
      throw error;
    }
    if (String(existing.customer_id) !== customerId) {
      throw fail('not_found', `address ${addressId} was not found`);
    }
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    const { address, formatted } = validateAddress(body);
    let row: Row;
    try {
      row = (await ctx.sdk.data.update({
        table: 'addresses',
        id: addressId,
        expected_version: existing.version,
        patch: addressPayload(address, formatted, customerId),
      })) as Row;
    } catch (error) {
      mapDataError(error);
    }
    return { status: 200, body: row };
  },

  async deleteAddress(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const customerId = textOf(params.id, 'id');
    const addressId = textOf(params.addressId, 'addressId');
    await loadCustomer(ctx, customerId);
    let existing: Row;
    try {
      existing = (await ctx.sdk.data.get({ table: 'addresses', id: addressId })) as Row;
    } catch (error) {
      if ((error as { code?: string })?.code === 'not_found') {
        throw fail('not_found', `address ${addressId} was not found`);
      }
      throw error;
    }
    if (String(existing.customer_id) !== customerId) {
      throw fail('not_found', `address ${addressId} was not found`);
    }
    try {
      await ctx.sdk.data.delete({ table: 'addresses', id: addressId });
    } catch (error) {
      mapDataError(error);
    }
    return { status: 200, body: { deleted: true } };
  },

  async validateAddressRoute(request: Record<string, Plain>, _ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    const addressInput = asRecord(body.address) ?? body;
    const result = validateAddress(addressInput);
    return { status: 200, body: result };
  },

  async validateAddressService(input: Record<string, Plain>, _ctx: PluginContext): Promise<Plain> {
    const addressInput = asRecord(input?.address) ?? input;
    return validateAddress(addressInput) as unknown as Plain;
  },

  async matchEmail(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const a = typeof input?.a === 'string' ? input.a.trim().toLowerCase() : '';
    const b = typeof input?.b === 'string' ? input.b.trim().toLowerCase() : '';
    const matched = await ctx.sdk.crypto.compare({ a, b });
    return { matched };
  },
};
