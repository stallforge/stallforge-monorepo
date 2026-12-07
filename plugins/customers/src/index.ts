import type { Plain, PluginContext, PluginModule } from '#sdk';
import { validateAddress } from './address.ts';
import {
  addressPayload,
  asRecord,
  emailOf,
  fail,
  listAll,
  loadCustomer,
  mapDataError,
  onlyKeys,
  optionalText,
  type Row,
  textOf,
} from './common.ts';
import { anonymizeCustomerRows, PLUGIN_NAME } from './erasure.ts';
import {
  anonymizeCustomerService,
  createCustomerService,
  deleteAddressService,
  findByEmailService,
  getCustomerService,
  listAddressesService,
  saveAddressService,
  updateCustomerService,
} from './services.ts';

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(ctx: PluginContext) {
    await ctx.sdk.events.on('privacy.erasure_requested', 'onErasureRequested');
  },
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

  async onErasureRequested(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input);
    if (body === null) throw fail('bad_input', 'erasure payload must be an object');
    const request_id = textOf(body.request_id, 'request_id');
    const customer_id = textOf(body.customer_id, 'customer_id');
    try {
      await anonymizeCustomerRows(ctx, customer_id);
    } catch (error) {
      // A staff hard delete may already have removed the customer row before erasure ran.
      if ((error as { code?: string })?.code !== 'not_found') {
        throw error;
      }
    }
    await ctx.sdk.events.emit('privacy.erasure_completed', {
      request_id,
      plugin: PLUGIN_NAME,
    });
    return { completed: true };
  },

  createCustomerService,
  getCustomerService,
  findByEmailService,
  updateCustomerService,
  listAddressesService,
  saveAddressService,
  deleteAddressService,
  anonymizeCustomerService,
};
