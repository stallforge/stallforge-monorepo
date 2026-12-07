import type { Plain, PluginContext } from '#sdk';
import {
  type AccountsSdk,
  base64url,
  bodyOf,
  type CustomerView,
  emailOf,
  fail,
  isCode,
  now,
  numberSetting,
  onlyKeys,
  type RouteRequest,
  type Row,
  reply,
  safeCustomer,
  sdkOf,
} from './support.ts';
import { queueVerificationMail, queueWelcomeMail } from './tokens.ts';

const REGISTER_KEYS = ['email', 'password', 'first_name', 'last_name', 'phone', 'marketing_opt_in', 'locale'] as const;

const SIGN_IN_KEYS = ['email', 'password', 'guest_cart_id', 'customer_cart_id'] as const;

let dummyHashPromise: Promise<string> | null = null;

async function dummyHash(sdk: AccountsSdk): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = (async () => {
      const raw = base64url(await sdk.crypto.random_bytes({ length: 24 }));
      const { hash } = await sdk.crypto.password_hash({ password: raw });
      return hash;
    })();
  }
  return dummyHashPromise;
}

async function credentialsFor(sdk: AccountsSdk, customerId: string): Promise<Row | null> {
  const listed = await sdk.data.list({
    table: 'customer_credentials',
    where: { customer_id: customerId },
    limit: 1,
  });
  return listed.items[0] ?? null;
}

async function verificationRequired(ctx: PluginContext): Promise<boolean> {
  return (await ctx.sdk.settings.get('email_verification_enabled')) === true;
}

export async function register(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const body = bodyOf(request);
  onlyKeys(body, REGISTER_KEYS);
  const email = emailOf(body.email);
  if (typeof body.password !== 'string') throw fail('bad_input', 'password must be text');
  const password = body.password;
  for (const key of ['first_name', 'last_name', 'phone'] as const) {
    if (body[key] !== undefined && typeof body[key] !== 'string') {
      throw fail('bad_input', `${key} must be text`);
    }
  }
  if (body.marketing_opt_in !== undefined && typeof body.marketing_opt_in !== 'boolean') {
    throw fail('bad_input', 'marketing_opt_in must be a boolean');
  }
  if (body.locale !== undefined && typeof body.locale !== 'string') {
    throw fail('bad_input', 'locale must be text');
  }

  const existing = (await sdk.plugins.call({
    plugin: 'customers',
    service: 'find_by_email',
    input: { email },
  })) as { customer: CustomerView | null };

  const { hash } = await sdk.crypto.password_hash({ password });
  const emailVerificationRequired = await verificationRequired(ctx);

  if (existing.customer !== null) {
    return reply(202, { ok: true, email_verification_required: emailVerificationRequired });
  }

  let customer: CustomerView;
  try {
    const created = (await sdk.plugins.call({
      plugin: 'customers',
      service: 'create_customer',
      input: {
        email,
        ...(typeof body.first_name === 'string' ? { first_name: body.first_name } : {}),
        ...(typeof body.last_name === 'string' ? { last_name: body.last_name } : {}),
        ...(typeof body.phone === 'string' ? { phone: body.phone } : {}),
        ...(typeof body.marketing_opt_in === 'boolean' ? { marketing_opt_in: body.marketing_opt_in } : {}),
      },
    })) as { customer: CustomerView };
    customer = created.customer;
  } catch (error) {
    if (isCode(error, 'conflict')) {
      return reply(202, { ok: true, email_verification_required: emailVerificationRequired });
    }
    throw error;
  }

  const at = now().toISOString();
  await sdk.data.insert_if_absent({
    table: 'customer_credentials',
    key: ['customer_id'],
    row: {
      customer_id: customer.id,
      password_hash: hash,
      password_changed_at: at,
      failed_count: 0,
      locked_until: null,
    },
  });

  await sdk.events.emit('customer.registered', { customer_id: customer.id });

  const locale = typeof body.locale === 'string' ? body.locale : undefined;
  await queueWelcomeMail(ctx, {
    customer_id: customer.id,
    email,
    first_name: typeof body.first_name === 'string' ? body.first_name : '',
    locale,
  });
  if (emailVerificationRequired) {
    await queueVerificationMail(ctx, customer, locale);
  }

  return reply(202, { ok: true, email_verification_required: emailVerificationRequired });
}

export async function signIn(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const body = bodyOf(request);
  onlyKeys(body, SIGN_IN_KEYS);
  const email = emailOf(body.email);
  if (typeof body.password !== 'string') throw fail('bad_input', 'password must be text');
  const password = body.password;

  const found = (await sdk.plugins.call({
    plugin: 'customers',
    service: 'find_by_email',
    input: { email },
  })) as { customer: CustomerView | null };
  const customer = found.customer;
  const row = customer ? await credentialsFor(sdk, customer.id) : null;

  const verify = await sdk.crypto.password_verify({
    password,
    hash: row?.password_hash ? String(row.password_hash) : await dummyHash(sdk),
  });

  const lockedUntil = typeof row?.locked_until === 'string' ? row.locked_until : null;
  const locked = lockedUntil !== null && Date.parse(lockedUntil) > now().getTime();
  const failed = !customer || !row || !verify.ok || locked;

  if (failed) {
    if (row && !locked) {
      const updated = await sdk.data.adjust({
        table: 'customer_credentials',
        id: row.id,
        add: { failed_count: 1 },
      });
      const maxFailed = await numberSetting(ctx, 'max_failed_sign_ins', 10);
      const failedCount = Number(updated.failed_count ?? 0);
      if (failedCount >= maxFailed) {
        const lockoutMinutes = await numberSetting(ctx, 'lockout_minutes', 15);
        const until = new Date(now().getTime() + lockoutMinutes * 60_000).toISOString();
        await sdk.data.adjust({
          table: 'customer_credentials',
          id: row.id,
          set: { locked_until: until, failed_count: 0 },
        });
      }
    }
    if (customer) {
      await sdk.audit.record({ action: 'customer.sign_in_failed', target: customer.id });
    }
    throw fail('unauthenticated', 'invalid credentials', { reason: 'invalid_credentials' });
  }

  await sdk.data.adjust({
    table: 'customer_credentials',
    id: row.id,
    set: { failed_count: 0, locked_until: null },
  });

  if (verify.needs_rehash) {
    const { hash } = await sdk.crypto.password_hash({ password });
    await sdk.data.adjust({
      table: 'customer_credentials',
      id: row.id,
      set: { password_hash: hash },
    });
  }

  if ((await verificationRequired(ctx)) && customer.email_verified_at === null) {
    throw fail('forbidden', 'email is not verified', { reason: 'email_not_verified' });
  }

  const session = await sdk.sessions.issue_customer({ customer_id: customer.id });
  const responseBody: {
    customer: Plain;
    cart_merge: string;
    cart?: { id: string; merged_count: number };
  } = { customer: safeCustomer(customer), cart_merge: 'none' };

  if (typeof body.guest_cart_id === 'string' && body.guest_cart_id !== '') {
    const guestCartToken = String(request.headers?.['x-cart-token'] ?? '');
    const customerCartId =
      typeof body.customer_cart_id === 'string' && body.customer_cart_id !== '' ? body.customer_cart_id : undefined;
    try {
      const merged = (await sdk.plugins.call({
        plugin: 'cart',
        service: 'merge_cart',
        input: {
          guest_cart_id: body.guest_cart_id,
          guest_cart_token: guestCartToken,
          customer_id: customer.id,
          ...(customerCartId ? { customer_cart_id: customerCartId } : {}),
        },
      })) as { cart_id: string; merged_count: number };
      responseBody.cart = { id: merged.cart_id, merged_count: merged.merged_count };
      responseBody.cart_merge = 'merged';
    } catch (error) {
      const code =
        typeof (error as { code?: string } | null)?.code === 'string'
          ? (error as { code: string }).code
          : 'internal_error';
      await sdk.audit.record({
        action: 'customer.cart_merge_failed',
        target: customer.id,
        details: { code },
      });
      responseBody.cart_merge = 'failed';
    }
  }

  return reply(200, responseBody, { 'set-cookie': session.set_cookie });
}
