import type { Plain, PluginContext } from '#sdk';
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
import { anonymizeCustomerRows } from './erasure.ts';

export type CustomerView = {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  status: string;
  email_verified_at: string | null;
  marketing_opt_in: boolean | null;
};

export type AddressView = Record<string, Plain>;

const MAX_TEXT = 200;
const MAX_ADDRESSES = 50;
const MAX_RETRIES = 3;
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

function optionalBoundedText(value: unknown, label: string): string | null {
  const text = optionalText(value, label);
  if (text !== null && text.length > MAX_TEXT) {
    throw fail('bad_input', `${label} must be at most ${MAX_TEXT} characters`);
  }
  return text;
}

function optionalBoolean(value: unknown, label: string): boolean | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'boolean') throw fail('bad_input', `${label} must be a boolean`);
  return value;
}

function optionalIsoTimestamp(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !ISO_TS_RE.test(value)) {
    throw fail('bad_input', `${label} must be an ISO 8601 UTC timestamp or null`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 19) !== value.slice(0, 19)) {
    throw fail('bad_input', `${label} must be a valid ISO 8601 UTC timestamp`);
  }
  return value;
}

function toCustomerView(row: Row): CustomerView {
  return {
    id: String(row.id),
    email: String(row.email),
    first_name: typeof row.first_name === 'string' ? row.first_name : null,
    last_name: typeof row.last_name === 'string' ? row.last_name : null,
    phone: typeof row.phone === 'string' ? row.phone : null,
    status: String(row.status),
    email_verified_at: typeof row.email_verified_at === 'string' ? row.email_verified_at : null,
    marketing_opt_in: typeof row.marketing_opt_in === 'boolean' ? row.marketing_opt_in : null,
  };
}

function toAddressView(row: Row): AddressView {
  return {
    id: String(row.id),
    customer_id: String(row.customer_id),
    first_name: String(row.first_name),
    last_name: String(row.last_name),
    company: typeof row.company === 'string' ? row.company : null,
    line1: String(row.line1),
    line2: typeof row.line2 === 'string' ? row.line2 : null,
    city: String(row.city),
    region: typeof row.region === 'string' ? row.region : null,
    postal_code: String(row.postal_code),
    country: String(row.country),
    phone: typeof row.phone === 'string' ? row.phone : null,
    formatted: String(row.formatted),
    is_default: typeof row.is_default === 'boolean' ? row.is_default : null,
  };
}

async function loadActiveCustomer(ctx: PluginContext, customerId: string): Promise<Row> {
  const row = await loadCustomer(ctx, customerId);
  if (row.status === 'anonymized') {
    throw fail('not_found', `customer ${customerId} was not found`);
  }
  return row;
}

async function loadOwnedAddress(ctx: PluginContext, customerId: string, addressId: string): Promise<Row> {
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
  return existing;
}

async function setDefaultAddressBatch(
  ctx: PluginContext,
  customerId: string,
  targetId: string,
  targetPatchExtra: Record<string, Plain> = {},
): Promise<Row> {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    const target = await loadOwnedAddress(ctx, customerId, targetId);
    const addresses = await listAll(ctx, 'addresses', { customer_id: customerId });
    const operations: Parameters<PluginContext['sdk']['data']['batch']>[0]['operations'] = [
      {
        op: 'update',
        table: 'addresses',
        id: targetId,
        expected_version: target.version,
        patch: { ...targetPatchExtra, is_default: true },
      },
      ...addresses
        .filter((item) => String(item.id) !== targetId)
        .map((item) => ({
          op: 'update' as const,
          table: 'addresses',
          id: String(item.id),
          expected_version: item.version,
          patch: { is_default: false },
        })),
    ];

    try {
      const result = await ctx.sdk.data.batch({
        preconditions: [{ kind: 'version_is', table: 'addresses', id: targetId, version: target.version }],
        operations,
      });
      return result.results[0] as Row;
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === 'precondition_failed' || code === 'version_conflict') {
        continue;
      }
      mapDataError(error);
    }
  }
  throw fail('conflict', `address ${targetId} changed concurrently while setting default`);
}

export async function createCustomerService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(input);
  if (body === null) throw fail('bad_input', 'input must be an object');
  onlyKeys(body, ['email', 'first_name', 'last_name', 'phone', 'marketing_opt_in'], 'input');
  const email = emailOf(body.email);
  const first_name = optionalBoundedText(body.first_name, 'first_name');
  const last_name = optionalBoundedText(body.last_name, 'last_name');
  const phone = optionalBoundedText(body.phone, 'phone');
  const marketing_opt_in = optionalBoolean(body.marketing_opt_in, 'marketing_opt_in');

  let row: Row;
  try {
    row = (await ctx.sdk.data.insert({
      table: 'customers',
      row: {
        email,
        first_name,
        last_name,
        phone,
        status: 'active',
        email_verified_at: null,
        marketing_opt_in,
        deleted_at: null,
        anonymized_at: null,
      },
    })) as Row;
  } catch (error) {
    mapDataError(error);
  }
  return { customer: toCustomerView(row) };
}

export async function getCustomerService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(input);
  if (body === null) throw fail('bad_input', 'input must be an object');
  onlyKeys(body, ['customer_id'], 'input');
  const customerId = textOf(body.customer_id, 'customer_id');
  const row = await loadActiveCustomer(ctx, customerId);
  return { customer: toCustomerView(row) };
}

export async function findByEmailService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(input);
  if (body === null) return { customer: null };
  onlyKeys(body, ['email'], 'input');
  let email: string;
  try {
    email = emailOf(body.email);
  } catch (error) {
    // Malformed email queries answer null rather than disclosing format errors to callers.
    if ((error as { code?: string })?.code === 'bad_input') return { customer: null };
    throw error;
  }
  const page = await ctx.sdk.data.list({
    table: 'customers',
    where: { email },
    limit: 1,
  });
  const row = page.items[0] as Row | undefined;
  if (!row || row.status === 'anonymized') {
    return { customer: null };
  }
  return { customer: toCustomerView(row) };
}

export async function updateCustomerService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(input);
  if (body === null) throw fail('bad_input', 'input must be an object');
  onlyKeys(body, ['customer_id', 'patch'], 'input');
  const customerId = textOf(body.customer_id, 'customer_id');
  const rawPatch = asRecord(body.patch);
  if (rawPatch === null) throw fail('bad_input', 'patch must be an object');
  onlyKeys(rawPatch, ['email', 'first_name', 'last_name', 'phone', 'marketing_opt_in', 'email_verified_at'], 'patch');

  const parsedPatch: Record<string, Plain> = {};
  if (rawPatch.email !== undefined) parsedPatch.email = emailOf(rawPatch.email);
  if (rawPatch.first_name !== undefined) {
    parsedPatch.first_name = optionalBoundedText(rawPatch.first_name, 'first_name');
  }
  if (rawPatch.last_name !== undefined) {
    parsedPatch.last_name = optionalBoundedText(rawPatch.last_name, 'last_name');
  }
  if (rawPatch.phone !== undefined) parsedPatch.phone = optionalBoundedText(rawPatch.phone, 'phone');
  if (rawPatch.marketing_opt_in !== undefined) {
    parsedPatch.marketing_opt_in = optionalBoolean(rawPatch.marketing_opt_in, 'marketing_opt_in');
  }
  if (rawPatch.email_verified_at !== undefined) {
    parsedPatch.email_verified_at = optionalIsoTimestamp(rawPatch.email_verified_at, 'email_verified_at');
  }

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    const existing = await loadActiveCustomer(ctx, customerId);
    const effectivePatch: Record<string, Plain> = { ...parsedPatch };
    if (
      effectivePatch.email !== undefined &&
      effectivePatch.email !== existing.email &&
      rawPatch.email_verified_at === undefined
    ) {
      effectivePatch.email_verified_at = null;
    }

    if (Object.keys(effectivePatch).length === 0) {
      return { customer: toCustomerView(existing) };
    }

    try {
      const updated = (await ctx.sdk.data.update({
        table: 'customers',
        id: customerId,
        expected_version: existing.version,
        patch: effectivePatch,
      })) as Row;
      return { customer: toCustomerView(updated) };
    } catch (error) {
      if ((error as { code?: string })?.code === 'version_conflict') {
        continue;
      }
      mapDataError(error);
    }
  }
  throw fail('conflict', `customer ${customerId} changed concurrently during update`);
}

export async function listAddressesService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(input);
  if (body === null) throw fail('bad_input', 'input must be an object');
  onlyKeys(body, ['customer_id'], 'input');
  const customerId = textOf(body.customer_id, 'customer_id');
  await loadActiveCustomer(ctx, customerId);
  const rows = await listAll(ctx, 'addresses', { customer_id: customerId });
  rows.sort((a, b) => (a.is_default === true ? 0 : 1) - (b.is_default === true ? 0 : 1));
  return { items: rows.map(toAddressView) };
}

export async function saveAddressService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(input);
  if (body === null) throw fail('bad_input', 'input must be an object');
  onlyKeys(body, ['customer_id', 'address_id', 'address', 'is_default'], 'input');
  const customerId = textOf(body.customer_id, 'customer_id');
  const addressId =
    body.address_id === undefined || body.address_id === null ? undefined : textOf(body.address_id, 'address_id');
  const rawAddress = asRecord(body.address);
  if (rawAddress === null) throw fail('bad_input', 'address must be an object');
  let isDefault: boolean | null | undefined;
  if (body.is_default !== undefined) {
    isDefault = optionalBoolean(body.is_default, 'is_default');
  }

  await loadActiveCustomer(ctx, customerId);
  const { address, formatted } = validateAddress(rawAddress);
  const payload = addressPayload(address, formatted, customerId);

  if (addressId === undefined) {
    const existingAddresses = await listAll(ctx, 'addresses', { customer_id: customerId });
    if (existingAddresses.length >= MAX_ADDRESSES) {
      throw fail('conflict', `customer ${customerId} already has ${MAX_ADDRESSES} addresses`, {
        reason: 'address_limit',
      });
    }
    let inserted: Row;
    try {
      inserted = (await ctx.sdk.data.insert({
        table: 'addresses',
        row: {
          ...payload,
          is_default: isDefault === true ? existingAddresses.length === 0 : (isDefault ?? null),
        },
      })) as Row;
    } catch (error) {
      mapDataError(error);
    }
    if (isDefault === true && existingAddresses.length > 0) {
      const updated = await setDefaultAddressBatch(ctx, customerId, String(inserted.id));
      return { address: toAddressView(updated) };
    }
    return { address: toAddressView(inserted) };
  }

  if (isDefault === true) {
    const updated = await setDefaultAddressBatch(ctx, customerId, addressId, payload);
    return { address: toAddressView(updated) };
  }

  const existing = await loadOwnedAddress(ctx, customerId, addressId);
  const patch: Record<string, Plain> = {
    ...payload,
    ...(isDefault === undefined ? {} : { is_default: isDefault }),
  };
  let updated: Row;
  try {
    updated = (await ctx.sdk.data.update({
      table: 'addresses',
      id: addressId,
      expected_version: existing.version,
      patch,
    })) as Row;
  } catch (error) {
    mapDataError(error);
  }
  return { address: toAddressView(updated) };
}

export async function deleteAddressService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(input);
  if (body === null) throw fail('bad_input', 'input must be an object');
  onlyKeys(body, ['customer_id', 'address_id'], 'input');
  const customerId = textOf(body.customer_id, 'customer_id');
  const addressId = textOf(body.address_id, 'address_id');
  await loadActiveCustomer(ctx, customerId);
  await loadOwnedAddress(ctx, customerId, addressId);
  try {
    await ctx.sdk.data.delete({ table: 'addresses', id: addressId });
  } catch (error) {
    mapDataError(error);
  }
  return { deleted: true };
}

export async function anonymizeCustomerService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(input);
  if (body === null) throw fail('bad_input', 'input must be an object');
  onlyKeys(body, ['customer_id'], 'input');
  const customerId = textOf(body.customer_id, 'customer_id');
  return anonymizeCustomerRows(ctx, customerId);
}
