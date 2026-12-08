'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { copy } from '../../copy/cart.ts';
import { addLine, applyCode, type CartDeps, readCountry, removeCode, removeLine, setLine } from '../../lib/cart.ts';
import { store } from '../../lib/store.ts';

export type AddState = { status: 'idle' | 'added' | 'error'; message: string };

const VARIANT_ID = /^[^\s]{1,128}$/;
const DIGITS = /^[0-9]{1,6}$/;
const CODE = /^[A-Za-z0-9_-]{1,50}$/;
const NOTICES = new Set([
  'updated',
  'removed',
  'code_applied',
  'code_removed',
  'quantity_failed',
  'code_invalid',
  'failed',
]);

async function deps(): Promise<CartDeps> {
  const { env, client } = store();
  return {
    client,
    cookies: await cookies(),
    siteUrl: env.siteUrl,
    currency: env.currency,
  };
}

function quantityOf(text: FormDataEntryValue | null): number | null {
  const digits = typeof text === 'string' ? text.trim() : '';
  if (!DIGITS.test(digits)) return null;
  const value = Number(digits);
  return Number.isSafeInteger(value) && value >= 0 && value <= 100000 ? value : null;
}

export async function addToCart(_previous: AddState, formData: FormData): Promise<AddState> {
  const variantId = String(formData.get('variant_id') ?? '');
  const quantity = quantityOf(formData.get('quantity') ?? '1');
  if (!VARIANT_ID.test(variantId) || quantity === null || quantity < 1) {
    return { status: 'error', message: copy.addFailed(copy.errors.bad_input) };
  }
  const context = await deps();
  const result = await addLine(context, await readCountry(context.client, context.cookies), variantId, quantity);
  if (!result.ok) return { status: 'error', message: copy.addFailed(copy.errors[result.error.key]) };
  return { status: 'added', message: copy.added };
}

function noticePath(notice: string): string {
  return `/cart?notice=${NOTICES.has(notice) ? notice : 'failed'}`;
}

export async function setLineAction(formData: FormData): Promise<void> {
  const variantId = String(formData.get('variant_id') ?? '');
  const quantity = quantityOf(formData.get('quantity'));
  if (!VARIANT_ID.test(variantId) || quantity === null) {
    redirect(noticePath('quantity_failed'));
  }
  const result = await setLine(await deps(), variantId, quantity as number);
  redirect(noticePath(result.ok ? 'updated' : 'quantity_failed'));
}

export async function removeLineAction(formData: FormData): Promise<void> {
  const variantId = String(formData.get('variant_id') ?? '');
  if (!VARIANT_ID.test(variantId)) {
    redirect(noticePath('failed'));
  }
  const result = await removeLine(await deps(), variantId);
  redirect(noticePath(result.ok ? 'removed' : 'failed'));
}

export async function applyCodeAction(formData: FormData): Promise<void> {
  const code = String(formData.get('code') ?? '').trim();
  if (!CODE.test(code)) {
    redirect(noticePath('code_invalid'));
  }
  const result = await applyCode(await deps(), code);
  if (result.ok) {
    redirect(noticePath('code_applied'));
  }
  redirect(`/cart?notice=code_refused&reason=${encodeURIComponent(result.reason)}`);
}

export async function removeCodeAction(): Promise<void> {
  const result = await removeCode(await deps());
  redirect(noticePath(result.ok ? 'code_removed' : 'failed'));
}
