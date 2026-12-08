'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { CartView } from '../../lib/cart.ts';
import { loadCart } from '../../lib/cart.ts';
import { readCartCookies } from '../../lib/cart-session.ts';
import {
  type FlowDeps,
  finishFlow,
  type PlaceOutcome,
  type Proof,
  safeRedirectUrl,
  startFlow,
} from '../../lib/checkout.ts';
import { loadPaymentOrigins } from '../../lib/payment-origins.ts';
import { store } from '../../lib/store.ts';

async function flowDeps(): Promise<FlowDeps> {
  const { env, client } = store();
  return {
    client,
    cookies: await cookies(),
    siteUrl: env.siteUrl,
    provider: env.paymentProvider,
    nodeEnv: process.env.NODE_ENV,
    origins: () => loadPaymentOrigins(client),
  };
}

export type PlaceState =
  | { status: 'idle' }
  | { status: 'error'; outcome: PlaceOutcome }
  | { status: 'payment'; attemptId: string; provider: string; client: Record<string, unknown> | null };

export async function placeOrder(_previous: PlaceState, formData: FormData): Promise<PlaceState> {
  const outcome = await startFlow(await flowDeps(), {
    termsChecked: formData.get('terms') === 'on',
    marketingChecked: formData.get('marketing') === 'on',
    offeredKey: String(formData.get('attempt_key') ?? ''),
    seenVersion: String(formData.get('policy_version') ?? ''),
  });
  if (outcome.kind === 'ready') {
    return {
      status: 'payment',
      attemptId: outcome.attemptId,
      provider: outcome.provider,
      client: outcome.client,
    };
  }
  return { status: 'error', outcome };
}

const FLAT = /^[ -~]{1,2048}$/;

function proofOf(raw: unknown): Proof | null {
  const value = raw as { token?: unknown; provider_payload?: unknown } | null;
  if (typeof value?.token === 'string' && value.token.length >= 1 && value.token.length <= 256) {
    return { token: value.token };
  }
  const payload = value?.provider_payload;
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
    const entries = Object.entries(payload as Record<string, unknown>);
    if (
      entries.length >= 1 &&
      entries.length <= 16 &&
      entries.every(([k, v]) => /^[a-z_]{1,64}$/.test(k) && typeof v === 'string' && FLAT.test(v))
    ) {
      return { provider_payload: Object.fromEntries(entries) as Record<string, string> };
    }
  }
  return null;
}

export async function finishPayment(
  rawProof: unknown,
): Promise<{ kind: string; redirectUrl?: string | null; requestId?: string | null }> {
  const proof = proofOf(rawProof);
  if (proof === null) return { kind: 'error', requestId: null };
  const deps = await flowDeps();
  const { env, client } = store();
  const cart = await loadCart({
    client,
    cookies: deps.cookies,
    siteUrl: deps.siteUrl,
    currency: env.currency,
  });
  const outcome = await finishFlow(deps, proof, { email: cart?.email ?? '' });
  if (outcome.kind === 'placed') {
    redirect(`/order/${encodeURIComponent(outcome.order.number)}/confirmed`);
  }
  if (outcome.kind === 'pending') {
    const origins = await deps.origins();
    const safe = origins.ok ? safeRedirectUrl(outcome.redirectUrl, origins.origins) : null;
    if (safe === null) redirect('/checkout/return');
    return { kind: 'pending', redirectUrl: safe };
  }
  return outcome.kind === 'error' ? { kind: 'error', requestId: outcome.requestId } : { kind: outcome.kind };
}

export async function checkStatus(): Promise<void> {
  const outcome = await finishFlow(await flowDeps(), null, { checkStatus: true });
  if (outcome.kind === 'placed') {
    redirect(`/order/${encodeURIComponent(outcome.order.number)}/confirmed`);
  }
  if (outcome.kind === 'declined' || outcome.kind === 'changed') redirect('/checkout?error=payment');
  if (outcome.kind === 'no_attempt') redirect('/cart');
  redirect('/checkout/return');
}

const ADDRESS_FIELDS = [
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
] as const;
const REQUIRED = new Set(['first_name', 'last_name', 'line1', 'city', 'postal_code', 'country']);
const MAX = 200;
const REGION = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;

function addressFromFields(
  get: (name: string) => string | null,
):
  | { ok: true; value: Record<string, string> }
  | { ok: false; errors: Record<string, 'required' | 'too_long' | 'invalid'> } {
  const value: Record<string, string> = {};
  const errors: Record<string, 'required' | 'too_long' | 'invalid'> = {};
  for (const name of ADDRESS_FIELDS) {
    const text = (get(name) ?? '').trim();
    if (text === '') {
      if (REQUIRED.has(name)) errors[name] = 'required';
      continue;
    }
    if (text.length > MAX) {
      errors[name] = 'too_long';
      continue;
    }
    value[name] = name === 'country' || name === 'region' ? text.toUpperCase() : text;
  }
  if (value.region !== undefined && !REGION.test(value.region)) errors.region = 'invalid';
  if (value.country !== undefined && !/^[A-Z]{2}$/.test(value.country)) errors.country = 'invalid';
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value };
}

export type AddressState =
  | { status: 'idle' }
  | { status: 'ok'; cart: CartView }
  | { status: 'error'; errors: Record<string, 'required' | 'too_long' | 'invalid'>; form?: string };

function fieldGetter(formData: FormData, prefix: string) {
  return (name: string) => {
    const value = formData.get(`${prefix}${name}`);
    return typeof value === 'string' ? value : null;
  };
}

export async function saveAddresses(_previous: AddressState, formData: FormData): Promise<AddressState> {
  const shipping = addressFromFields(fieldGetter(formData, 'shipping_'));
  if (!shipping.ok) return { status: 'error', errors: shipping.errors };
  const same = formData.get('billing_same') === 'on';
  const billing = same ? shipping : addressFromFields(fieldGetter(formData, 'billing_'));
  if (!billing.ok)
    return {
      status: 'error',
      errors: Object.fromEntries(Object.entries(billing.errors).map(([k, v]) => [`billing_${k}`, v])),
    };
  const emailRaw = String(formData.get('email') ?? '').trim();
  if (emailRaw === '' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) || emailRaw.length > 200) {
    return { status: 'error', errors: { email: 'invalid' } };
  }
  const { env, client } = store();
  const jar = await cookies();
  const pair = readCartCookies(jar);
  if (pair === null) return { status: 'error', errors: {}, form: 'empty_cart' };
  try {
    const result = await client.setCartAddresses({
      id: pair.id,
      cartToken: pair.token,
      'X-Cart-Token': pair.token,
      body: {
        email: emailRaw,
        shipping_address: shipping.value,
        billing_address: billing.value,
      },
    });
    if (!result.ok) return { status: 'error', errors: {}, form: 'server' };
    const cart = await loadCart({ client, cookies: jar, siteUrl: env.siteUrl, currency: env.currency });
    if (cart === null) return { status: 'error', errors: {}, form: 'server' };
    return { status: 'ok', cart };
  } catch {
    return { status: 'error', errors: {}, form: 'network' };
  }
}

export type ShippingState = { status: 'idle' } | { status: 'ok'; cart: CartView } | { status: 'error'; reason: string };

export async function chooseShipping(_previous: ShippingState, formData: FormData): Promise<ShippingState> {
  const optionId = String(formData.get('shipping_option') ?? '').trim();
  if (optionId === '') return { status: 'error', reason: 'required' };
  const { env, client } = store();
  const jar = await cookies();
  const id = jar.get('cart_id')?.value;
  const token = jar.get('cart_token')?.value;
  if (!id || !token) return { status: 'error', reason: 'empty_cart' };
  try {
    const result = await client.setCartShippingOption({
      id,
      cartToken: token,
      'X-Cart-Token': token,
      body: { option_id: optionId },
    });
    if (!result.ok) return { status: 'error', reason: 'server' };
    const cart = await loadCart({ client, cookies: jar, siteUrl: env.siteUrl, currency: env.currency });
    if (cart === null) return { status: 'error', reason: 'server' };
    return { status: 'ok', cart };
  } catch {
    return { status: 'error', reason: 'network' };
  }
}
