import type { Plain, PluginContext } from '#sdk';
import {
  actorIdOf,
  actorOf,
  bodyOf,
  type CustomerView,
  fail,
  isCode,
  onlyKeys,
  type RouteRequest,
  reply,
  safeCustomer,
  sdkOf,
} from './support.ts';

const PROFILE_KEYS = ['first_name', 'last_name', 'phone', 'marketing_opt_in'] as const;
const ADDRESS_KEYS = [
  'first_name',
  'last_name',
  'company',
  'line1',
  'line2',
  'city',
  'region',
  'postal_code',
  'country',
  'phone',
  'is_default',
] as const;

type AddressView = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  line1: string | null;
  line2: string | null;
  city: string | null;
  region: string | null;
  postal_code: string | null;
  country: string | null;
  phone: string | null;
  formatted: string | null;
  is_default: boolean | null;
};

function safeAddress(address: AddressView): Plain {
  return {
    id: address.id,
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
    formatted: address.formatted,
    is_default: address.is_default,
  };
}

function mapServiceNotFound(error: unknown): never {
  if (isCode(error, 'not_found')) throw fail('not_found', 'not found');
  throw error;
}

export async function signOut(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const actor = actorOf(request);
  if (typeof actor.session_id !== 'string' || actor.session_id === '') {
    throw fail('unauthenticated', 'a customer session is required');
  }
  const out = await sdk.sessions.revoke_customer({ session_id: actor.session_id });
  return reply(200, { ok: true }, { 'set-cookie': out.clear_cookie });
}

export async function getMe(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const customer_id = actorIdOf(request);
  const got = (await sdk.plugins.call({
    plugin: 'customers',
    service: 'get_customer',
    input: { customer_id },
  })) as { customer: CustomerView };
  return reply(200, {
    customer: safeCustomer(got.customer),
    email_verified: Boolean(got.customer.email_verified_at),
  });
}

export async function updateMe(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const customer_id = actorIdOf(request);
  const body = bodyOf(request);
  onlyKeys(body, PROFILE_KEYS);
  const patch: Record<string, Plain> = {};
  for (const key of ['first_name', 'last_name', 'phone'] as const) {
    if (body[key] !== undefined) {
      if (typeof body[key] !== 'string' && body[key] !== null) throw fail('bad_input', `${key} must be text`);
      patch[key] = body[key] as Plain;
    }
  }
  if (body.marketing_opt_in !== undefined) {
    if (typeof body.marketing_opt_in !== 'boolean') throw fail('bad_input', 'marketing_opt_in must be a boolean');
    patch.marketing_opt_in = body.marketing_opt_in;
  }
  const got = (await sdk.plugins.call({
    plugin: 'customers',
    service: 'update_customer',
    input: { customer_id, patch },
  })) as { customer: CustomerView };
  return reply(200, { customer: safeCustomer(got.customer) });
}

export async function listAddresses(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const customer_id = actorIdOf(request);
  const got = (await sdk.plugins.call({
    plugin: 'customers',
    service: 'list_addresses',
    input: { customer_id },
  })) as { items: AddressView[] };
  return reply(200, { items: got.items.map(safeAddress) });
}

export async function createAddress(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const customer_id = actorIdOf(request);
  const body = bodyOf(request);
  onlyKeys(body, ADDRESS_KEYS);
  const isDefault = body.is_default;
  if (isDefault !== undefined && typeof isDefault !== 'boolean') {
    throw fail('bad_input', 'is_default must be a boolean');
  }
  const address: Record<string, Plain> = {};
  for (const key of ADDRESS_KEYS) {
    if (key === 'is_default') continue;
    if (body[key] !== undefined) address[key] = body[key] as Plain;
  }
  try {
    const got = (await sdk.plugins.call({
      plugin: 'customers',
      service: 'save_address',
      input: {
        customer_id,
        address,
        ...(typeof isDefault === 'boolean' ? { is_default: isDefault } : {}),
      },
    })) as { address: AddressView };
    return reply(201, { address: safeAddress(got.address) });
  } catch (error) {
    mapServiceNotFound(error);
  }
}

export async function updateAddress(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const customer_id = actorIdOf(request);
  const addressId = request.params?.id;
  if (typeof addressId !== 'string' || addressId === '') throw fail('bad_input', 'address id is required');
  const body = bodyOf(request);
  onlyKeys(body, ADDRESS_KEYS);
  const isDefault = body.is_default;
  if (isDefault !== undefined && typeof isDefault !== 'boolean') {
    throw fail('bad_input', 'is_default must be a boolean');
  }
  const address: Record<string, Plain> = {};
  for (const key of ADDRESS_KEYS) {
    if (key === 'is_default') continue;
    if (body[key] !== undefined) address[key] = body[key] as Plain;
  }
  try {
    const got = (await sdk.plugins.call({
      plugin: 'customers',
      service: 'save_address',
      input: {
        customer_id,
        address_id: addressId,
        address,
        ...(typeof isDefault === 'boolean' ? { is_default: isDefault } : {}),
      },
    })) as { address: AddressView };
    return reply(200, { address: safeAddress(got.address) });
  } catch (error) {
    mapServiceNotFound(error);
  }
}

export async function deleteAddress(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const customer_id = actorIdOf(request);
  const addressId = request.params?.id;
  if (typeof addressId !== 'string' || addressId === '') throw fail('bad_input', 'address id is required');
  try {
    await sdk.plugins.call({
      plugin: 'customers',
      service: 'delete_address',
      input: { customer_id, address_id: addressId },
    });
    return reply(200, { deleted: true });
  } catch (error) {
    mapServiceNotFound(error);
  }
}

export async function getMyOrders(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const customer_id = actorIdOf(request);
  const rawLimit = request.query?.limit;
  const limit = Math.min(50, Math.max(1, Number(rawLimit ?? 20) || 20));
  const cursor = typeof request.query?.cursor === 'string' ? request.query.cursor : undefined;
  const got = (await sdk.plugins.call({
    plugin: 'orders',
    service: 'list_by_customer',
    input: { customer_id, limit, ...(cursor ? { cursor } : {}) },
  })) as { items: Plain[]; next_cursor: string | null };
  return reply(200, { items: got.items, next_cursor: got.next_cursor });
}

export async function getMyOrder(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const customer_id = actorIdOf(request);
  const orderId = request.params?.id;
  if (typeof orderId !== 'string' || orderId === '') throw fail('bad_input', 'order id is required');
  try {
    const got = (await sdk.plugins.call({
      plugin: 'orders',
      service: 'get_order_for_customer',
      input: { customer_id, order_id: orderId },
    })) as { order: Plain };
    return reply(200, { order: got.order });
  } catch (error) {
    mapServiceNotFound(error);
  }
}

export async function claimGuestOrders(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const customer_id = actorIdOf(request);
  const got = (await sdk.plugins.call({
    plugin: 'customers',
    service: 'get_customer',
    input: { customer_id },
  })) as { customer: CustomerView };
  if (got.customer.email_verified_at === null) {
    throw fail('forbidden', 'email is not verified', { reason: 'email_not_verified' });
  }
  const claimed = (await sdk.plugins.call({
    plugin: 'orders',
    service: 'claim_guest_orders',
    input: { customer_id, email: got.customer.email },
  })) as { claimed_count: number; order_ids: string[] };
  await sdk.audit.record({
    action: 'customer.guest_orders_claimed',
    target: customer_id,
    details: { claimed_count: claimed.claimed_count },
  });
  return reply(200, { claimed_count: claimed.claimed_count, order_ids: claimed.order_ids });
}
