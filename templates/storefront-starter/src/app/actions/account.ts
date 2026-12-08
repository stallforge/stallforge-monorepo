'use server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  type AccountDeps,
  claimOrders,
  createAddress,
  deleteAddress,
  forgotFlow,
  lookupFlow,
  registerFlow,
  requestDeletionFlow,
  resetFlow,
  sendVerification,
  signInFlow,
  signOutFlow,
  updateAddress,
  updateMe,
  verifyFlow,
} from '../../lib/account.ts';
import { type AddressField, addressFromForm, type FieldError } from '../../lib/address-form.ts';
import { readEnv } from '../../lib/env.ts';
import { safeReturnPath } from '../../lib/redirect.ts';
import { store } from '../../lib/store.ts';

export type FormState = {
  status: 'idle' | 'error' | 'done';
  key: string | null; // a copy key, never server text
  email: string; // echoed so the field keeps its value; the password is never echoed
  fields: Partial<Record<AddressField | 'email' | 'password' | 'number', FieldError>>;
  order?: unknown; // lookup only; VERIFY: type it with the generated PublicOrder
};

const EMAIL = /^[^\s@]{1,64}@[^\s@.][^\s@]{0,253}$/;
const TOKEN = /^[A-Za-z0-9_-]{16,512}$/; // VERIFY: the token alphabet the plugin issues (base64url of random bytes)
const NUMBER = /^[A-Za-z0-9#-]{1,64}$/; // VERIFY: the order number series characters
const NAME = /^.{0,200}$/s;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const NOTICES = new Set([
  'saved',
  'deleted',
  'not_found',
  'failed',
  'profile_saved',
  'verification_sent',
  'claimed',
  'claim_failed',
]);

async function deps(): Promise<AccountDeps & { siteUrl: string }> {
  const env = readEnv(process.env);
  return { client: store().client, cookies: await cookies(), siteUrl: env.siteUrl };
}

const text = (form: FormData, name: string): string =>
  typeof form.get(name) === 'string' ? (form.get(name) as string) : '';
const failure = (key: string, extra: Partial<FormState> = {}): FormState => ({
  status: 'error',
  key,
  email: '',
  fields: {},
  ...extra,
});

function toSignIn(siteUrl: string, next: string): never {
  redirect(`/account/sign-in?next=${encodeURIComponent(safeReturnPath(next, siteUrl))}&expired=1`);
}

function withMarker(path: string, name: string, value: string): string {
  const url = new URL(path, 'https://marker.invalid');
  url.searchParams.set(name, value);
  return `${url.pathname}${url.search}`;
}

export async function signInAction(_previous: FormState, form: FormData): Promise<FormState> {
  const email = text(form, 'email').trim();
  const password = text(form, 'password'); // never trimmed, never echoed
  if (!EMAIL.test(email) || password === '' || password.length > 1024) return failure('sign_in_failed', { email });
  const context = await deps();
  const result = await signInFlow(context, { email, password });
  if (result.kind === 'refused') return failure(result.key, { email });
  const target = safeReturnPath(text(form, 'next'), context.siteUrl);
  redirect(result.merge === 'none' ? target : withMarker(target, 'merged', result.merge === 'merged' ? '1' : 'failed'));
}

export async function registerAction(_previous: FormState, form: FormData): Promise<FormState> {
  const email = text(form, 'email').trim();
  const password = text(form, 'password');
  const first = text(form, 'first_name').trim();
  const last = text(form, 'last_name').trim();
  if (!EMAIL.test(email)) return failure('check_details', { email, fields: { email: 'invalid' } });
  if (password === '') return failure('check_details', { email, fields: { password: 'required' } });
  if (!NAME.test(first) || !NAME.test(last)) return failure('check_details', { email });
  const key = await registerFlow(await deps(), {
    email,
    password,
    ...(first ? { first_name: first } : {}),
    ...(last ? { last_name: last } : {}),
    marketing_opt_in: form.get('marketing_opt_in') === 'on',
  });
  return key === 'check_email' ? { status: 'done', key, email: '', fields: {} } : failure(key, { email });
}

export async function forgotAction(_previous: FormState, form: FormData): Promise<FormState> {
  const email = text(form, 'email').trim();
  if (!EMAIL.test(email)) return failure('check_details', { email, fields: { email: 'invalid' } });
  await forgotFlow(await deps(), email); // the same words for every outcome
  return { status: 'done', key: 'sent', email: '', fields: {} };
}

/** The page never calls the server on load; this runs only when the visitor presses the button. */
export async function resetAction(_previous: FormState, form: FormData): Promise<FormState> {
  const token = text(form, 'token');
  const password = text(form, 'password');
  if (!TOKEN.test(token)) redirect('/account/reset-password?state=expired');
  if (password === '') return failure('password_rule', { fields: { password: 'required' } });
  const key = await resetFlow(await deps(), token, password);
  if (key === 'password_rule' || key === 'rate_limited' || key === 'unavailable') return failure(key);
  redirect(`/account/reset-password?state=${key === 'done' ? 'done' : key}`); // drops the token from the URL
}

export async function verifyAction(_previous: FormState, form: FormData): Promise<FormState> {
  const token = text(form, 'token');
  if (!TOKEN.test(token)) redirect('/account/verify-email?state=expired');
  const key = await verifyFlow(await deps(), token);
  if (key === 'rate_limited' || key === 'unavailable') return failure(key);
  redirect(`/account/verify-email?state=${key}`);
}

export async function lookupAction(_previous: FormState, form: FormData): Promise<FormState> {
  const number = text(form, 'number').trim();
  const email = text(form, 'email').trim();
  if (!NUMBER.test(number) || !EMAIL.test(email)) return failure('lookup_not_found', { email }); // the same words as a miss
  const result = await lookupFlow(await deps(), { number, email });
  if (result.kind === 'found') return { status: 'done', key: 'found', email: '', fields: {}, order: result.order };
  return failure(result.kind === 'rate_limited' ? 'rate_limited' : 'lookup_not_found', { email });
}

export async function signOutAction(): Promise<void> {
  await signOutFlow(await deps());
  redirect('/');
}

export async function sendVerificationAction(): Promise<void> {
  const context = await deps();
  const outcome = await sendVerification(context);
  if (outcome.kind === 'signed_out') toSignIn(context.siteUrl, '/account');
  redirect(`/account?notice=${outcome.kind === 'answer' && outcome.result.ok ? 'verification_sent' : 'failed'}`);
}

export async function claimOrdersAction(): Promise<void> {
  const context = await deps();
  const outcome = await claimOrders(context);
  if (outcome.kind === 'signed_out') toSignIn(context.siteUrl, '/account');
  redirect(`/account?notice=${outcome.kind === 'answer' && outcome.result.ok ? 'claimed' : 'claim_failed'}`);
}

export async function updateProfileAction(_previous: FormState, form: FormData): Promise<FormState> {
  const first = text(form, 'first_name').trim();
  const last = text(form, 'last_name').trim();
  const phone = text(form, 'phone').trim();
  if (!NAME.test(first) || !NAME.test(last) || !NAME.test(phone)) return failure('check_details');
  const context = await deps();
  const outcome = await updateMe(context, {
    first_name: first,
    last_name: last,
    phone: phone === '' ? null : phone,
    marketing_opt_in: form.get('marketing_opt_in') === 'on',
  });
  if (outcome.kind === 'signed_out') toSignIn(context.siteUrl, '/account/profile');
  if (outcome.kind === 'unavailable' || !outcome.result.ok) return failure('failed');
  return { status: 'done', key: 'profile_saved', email: '', fields: {} };
}

export async function saveAddressAction(_previous: FormState, form: FormData): Promise<FormState> {
  const id = text(form, 'id');
  if (id !== '' && !ID.test(id)) redirect('/account/addresses?notice=not_found');
  const parsed = addressFromForm(form, id === '' ? 'create' : 'update');
  if (!parsed.ok) return failure('check_details', { fields: parsed.errors });
  const context = await deps();
  const outcome =
    id === '' ? await createAddress(context, parsed.value) : await updateAddress(context, id, parsed.value);
  if (outcome.kind === 'signed_out') toSignIn(context.siteUrl, '/account/addresses');
  if (outcome.kind === 'unavailable') return failure('failed');
  if (!outcome.result.ok) {
    if (outcome.result.status === 404) redirect('/account/addresses?notice=not_found');
    return failure('address_refused'); // the server names the field only in text the starter does not show
  }
  redirect('/account/addresses?notice=saved');
}

export async function deleteAddressAction(form: FormData): Promise<void> {
  const id = text(form, 'id');
  if (!ID.test(id)) redirect('/account/addresses?notice=not_found');
  const context = await deps();
  const outcome = await deleteAddress(context, id);
  if (outcome.kind === 'signed_out') toSignIn(context.siteUrl, '/account/addresses');
  const notice =
    outcome.kind === 'answer'
      ? outcome.result.ok
        ? 'deleted'
        : outcome.result.status === 404
          ? 'not_found'
          : 'failed'
      : 'failed';
  redirect(`/account/addresses?notice=${NOTICES.has(notice) ? notice : 'failed'}`);
}

export async function requestDeletionAction(_previous: FormState, form: FormData): Promise<FormState> {
  const password = text(form, 'password');
  if (password === '' || password.length > 1024)
    return failure('deletion_failed', { fields: { password: 'required' } });
  const context = await deps();
  const result = await requestDeletionFlow(context, password);
  if (result.kind === 'signed_out') toSignIn(context.siteUrl, '/account/privacy');
  if (result.kind === 'received') return { status: 'done', key: 'deletion_received', email: '', fields: {} };
  return failure(result.kind === 'blocked' ? 'deletion_blocked' : 'deletion_failed');
}
