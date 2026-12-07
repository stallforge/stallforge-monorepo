import type { Plain, PluginContext } from '#sdk';
import {
  type AccountsSdk,
  actorIdOf,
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
  sdkOf,
} from './support.ts';

const DAY_MS = 86_400_000;
const THROTTLE_MS = 60_000;

async function newToken(ctx: PluginContext): Promise<{ raw: string; hash: string }> {
  const sdk = sdkOf(ctx);
  const raw = base64url(await sdk.crypto.random_bytes({ length: 32 }));
  const hash = await sdk.crypto.sha256({ data_text: raw });
  return { raw, hash };
}

export async function issueToken(
  ctx: PluginContext,
  input: { customer_id: string; purpose: string; ttl_ms: number },
): Promise<{ raw: string; hash: string; expires_at: string }> {
  const sdk = sdkOf(ctx);
  const listed = await sdk.data.list({
    table: 'customer_tokens',
    where: { customer_id: input.customer_id, purpose: input.purpose },
    limit: 200,
  });
  const stamp = now();
  for (const row of listed.items) {
    if (Number(row.use_count ?? 0) === 0 && Date.parse(String(row.expires_at)) > stamp.getTime()) {
      await sdk.data.adjust({
        table: 'customer_tokens',
        id: row.id,
        set: { expires_at: stamp.toISOString() },
      });
    }
  }
  const { raw, hash } = await newToken(ctx);
  const expiresAt = new Date(stamp.getTime() + input.ttl_ms).toISOString();
  const pruneAfter = new Date(Date.parse(expiresAt) + DAY_MS).toISOString();
  await sdk.data.insert({
    table: 'customer_tokens',
    row: {
      customer_id: input.customer_id,
      purpose: input.purpose,
      token_hash: hash,
      expires_at: expiresAt,
      use_count: 0,
      prune_after: pruneAfter,
    },
  });
  return { raw, hash, expires_at: expiresAt };
}

export async function recentlyIssued(
  ctx: PluginContext,
  customerId: string,
  purpose: string,
  ttlMs: number,
): Promise<boolean> {
  const sdk = sdkOf(ctx);
  const listed = await sdk.data.list({
    table: 'customer_tokens',
    where: { customer_id: customerId, purpose },
    limit: 200,
  });
  const threshold = now().getTime() - THROTTLE_MS;
  const stamp = now().getTime();
  for (const row of listed.items) {
    if (Number(row.use_count ?? 0) !== 0) continue;
    const expiresAt = Date.parse(String(row.expires_at));
    if (!(expiresAt > stamp)) continue;
    const issuedAt = expiresAt - ttlMs;
    if (issuedAt > threshold) return true;
  }
  return false;
}

export async function consumeToken(ctx: PluginContext, raw: string, purpose: string): Promise<{ customer_id: string }> {
  const sdk = sdkOf(ctx);
  const hash = await sdk.crypto.sha256({ data_text: raw });
  const listed = await sdk.data.list({
    table: 'customer_tokens',
    where: { token_hash: hash },
    limit: 1,
  });
  const row = listed.items[0] as Row | undefined;
  if (!row || row.purpose !== purpose) {
    throw fail('bad_input', 'token is not valid', { reason: 'token_invalid' });
  }
  const same = await sdk.crypto.compare({ a: String(row.token_hash), b: hash });
  if (!same) throw fail('bad_input', 'token is not valid', { reason: 'token_invalid' });
  if (Date.parse(String(row.expires_at)) <= now().getTime()) {
    throw fail('bad_input', 'token has expired', { reason: 'token_expired' });
  }
  try {
    await sdk.data.adjust({
      table: 'customer_tokens',
      id: row.id,
      require: [{ field: 'use_count', op: 'eq', value: 0 }],
      add: { use_count: 1 },
    });
  } catch (error) {
    if (isCode(error, 'precondition_failed')) {
      throw fail('bad_input', 'token was already used', { reason: 'token_used' });
    }
    throw error;
  }
  return { customer_id: String(row.customer_id) };
}

export async function queueMail(
  ctx: PluginContext,
  input: {
    event_name: string;
    recipient_email: string;
    customer_id: string;
    idempotency_key: string;
    vars: Record<string, string>;
    redactable_fields?: string[];
    redact_after?: string;
    locale?: string;
  },
): Promise<boolean> {
  const sdk = sdkOf(ctx);
  try {
    await sdk.plugins.call({
      plugin: 'notification-templates',
      service: 'queue_notification',
      input: {
        event_name: input.event_name,
        recipient_email: input.recipient_email,
        customer_id: input.customer_id,
        idempotency_key: input.idempotency_key,
        vars: input.vars,
        ...(input.locale ? { locale: input.locale } : {}),
        ...(input.redactable_fields ? { redactable_fields: input.redactable_fields } : {}),
        ...(input.redact_after ? { redact_after: input.redact_after } : {}),
      },
    });
    return true;
  } catch (error) {
    const code =
      typeof (error as { code?: string } | null)?.code === 'string'
        ? (error as { code: string }).code
        : 'internal_error';
    await sdk.audit.record({
      action: 'customer.mail_queue_failed',
      target: input.customer_id,
      details: { code },
    });
    return false;
  }
}

export async function linkFor(ctx: PluginContext, pathSetting: string, raw: string): Promise<string> {
  const base = String((await ctx.sdk.settings.get('storefront_base_url')) ?? '');
  if (base === '') throw fail('not_configured', 'storefront_base_url is not set');
  const okHttps = base.startsWith('https://');
  const okLocal = base.startsWith('http://localhost');
  if (!okHttps && !okLocal) throw fail('not_configured', 'storefront_base_url must be https');
  const pathValue = String((await ctx.sdk.settings.get(pathSetting)) ?? '');
  const trimmed = base.replace(/\/+$/u, '');
  const pathPart = pathValue.startsWith('/') ? pathValue : `/${pathValue}`;
  return `${trimmed}${pathPart}?token=${raw}`;
}

export async function pruneTokens(ctx: PluginContext, nowIso?: string): Promise<{ pruned: number }> {
  const sdk = sdkOf(ctx);
  const stamp = nowIso ?? now().toISOString();
  let pruned = 0;
  for (;;) {
    const page = await sdk.data.list({
      table: 'customer_tokens',
      where: { prune_after: { lt: stamp } },
      limit: 100,
    });
    if (page.items.length === 0) break;
    await sdk.data.batch({
      operations: page.items.map((row) => ({ op: 'delete', table: 'customer_tokens', id: row.id })),
    });
    pruned += page.items.length;
  }
  return { pruned };
}

async function resetTtlMs(ctx: PluginContext): Promise<{ ttlMs: number; minutes: number }> {
  let minutes = await numberSetting(ctx, 'reset_ttl_minutes', 15);
  if (minutes > 1440) minutes = 1440;
  return { ttlMs: minutes * 60_000, minutes };
}

async function verifyTtlMs(ctx: PluginContext): Promise<number> {
  const hours = await numberSetting(ctx, 'verify_ttl_hours', 24);
  return Math.max(hours, 0) * 3_600_000;
}

async function credentialsFor(sdk: AccountsSdk, customerId: string): Promise<Row | null> {
  const listed = await sdk.data.list({
    table: 'customer_credentials',
    where: { customer_id: customerId },
    limit: 1,
  });
  return listed.items[0] ?? null;
}

export async function queueVerificationMail(
  ctx: PluginContext,
  customer: CustomerView,
  locale?: string,
): Promise<boolean> {
  const ttlMs = await verifyTtlMs(ctx);
  if (await recentlyIssued(ctx, customer.id, 'verify_email', ttlMs)) return true;
  const issued = await issueToken(ctx, { customer_id: customer.id, purpose: 'verify_email', ttl_ms: ttlMs });
  const verifyUrl = await linkFor(ctx, 'verify_link_path', issued.raw);
  const redactAfter = new Date(now().getTime() + DAY_MS).toISOString();
  return queueMail(ctx, {
    event_name: 'customer.email_verification_requested',
    recipient_email: customer.email,
    customer_id: customer.id,
    idempotency_key: `customer.email_verification_requested:${issued.hash}`,
    vars: { verify_url: verifyUrl },
    redactable_fields: ['verify_url'],
    redact_after: redactAfter,
    locale,
  });
}

export async function queueWelcomeMail(
  ctx: PluginContext,
  input: { customer_id: string; email: string; first_name: string; locale?: string },
): Promise<boolean> {
  return queueMail(ctx, {
    event_name: 'customer.registered',
    recipient_email: input.email,
    customer_id: input.customer_id,
    idempotency_key: `customer.registered:${input.customer_id}`,
    vars: { first_name: input.first_name },
    locale: input.locale,
  });
}

export async function requestPasswordReset(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const body = bodyOf(request);
  onlyKeys(body, ['email']);
  const email = emailOf(body.email);
  const found = (await sdk.plugins.call({
    plugin: 'customers',
    service: 'find_by_email',
    input: { email },
  })) as { customer: CustomerView | null };
  const customer = found.customer;
  if (customer) {
    const { ttlMs, minutes } = await resetTtlMs(ctx);
    if (!(await recentlyIssued(ctx, customer.id, 'reset_password', ttlMs))) {
      const issued = await issueToken(ctx, {
        customer_id: customer.id,
        purpose: 'reset_password',
        ttl_ms: ttlMs,
      });
      const resetUrl = await linkFor(ctx, 'reset_link_path', issued.raw);
      const redactAfter = new Date(now().getTime() + DAY_MS).toISOString();
      await queueMail(ctx, {
        event_name: 'customer.password_reset_requested',
        recipient_email: customer.email,
        customer_id: customer.id,
        idempotency_key: `customer.password_reset_requested:${issued.hash}`,
        vars: { reset_url: resetUrl, ttl_minutes: String(minutes) },
        redactable_fields: ['reset_url'],
        redact_after: redactAfter,
      });
    }
  }
  return reply(202, { ok: true });
}

export async function resetPassword(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const body = bodyOf(request);
  onlyKeys(body, ['token', 'password']);
  if (typeof body.token !== 'string' || body.token === '') throw fail('bad_input', 'token is required');
  if (typeof body.password !== 'string') throw fail('bad_input', 'password must be text');
  const { hash } = await sdk.crypto.password_hash({ password: body.password });
  const { customer_id } = await consumeToken(ctx, body.token, 'reset_password');
  const at = now().toISOString();
  const row = await credentialsFor(sdk, customer_id);
  if (row) {
    await sdk.data.adjust({
      table: 'customer_credentials',
      id: row.id,
      set: { password_hash: hash, password_changed_at: at, failed_count: 0, locked_until: null },
    });
  } else {
    await sdk.data.insert_if_absent({
      table: 'customer_credentials',
      key: ['customer_id'],
      row: {
        customer_id,
        password_hash: hash,
        password_changed_at: at,
        failed_count: 0,
        locked_until: null,
      },
    });
  }

  const got = (await sdk.plugins.call({
    plugin: 'customers',
    service: 'get_customer',
    input: { customer_id },
  })) as { customer: CustomerView };
  if (got.customer.email_verified_at === null) {
    await sdk.plugins.call({
      plugin: 'customers',
      service: 'update_customer',
      input: { customer_id, patch: { email_verified_at: at } },
    });
  }
  await sdk.sessions.revoke_customer({ customer_id });
  await sdk.events.emit('customer.password_changed', { customer_id });
  await sdk.audit.record({ action: 'customer.password_reset', target: customer_id });
  return reply(200, { ok: true });
}

export async function verifyEmail(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const body = bodyOf(request);
  onlyKeys(body, ['token']);
  if (typeof body.token !== 'string' || body.token === '') throw fail('bad_input', 'token is required');
  try {
    const { customer_id } = await consumeToken(ctx, body.token, 'verify_email');
    const at = now().toISOString();
    await sdk.plugins.call({
      plugin: 'customers',
      service: 'update_customer',
      input: { customer_id, patch: { email_verified_at: at } },
    });
    await sdk.events.emit('customer.email_verified', { customer_id });
    return reply(200, { verified: true });
  } catch (error) {
    if (isCode(error, 'bad_input') && (error as { details?: { reason?: string } }).details?.reason === 'token_used') {
      // Fall through: look up by hashing again is not possible after consume; re-read is not available.
      // Plan: on token_used, get_customer for the token's customer. consumeToken already failed without returning id.
      // Re-resolve the token row to learn the customer id.
      const hash = await sdk.crypto.sha256({ data_text: body.token });
      const listed = await sdk.data.list({ table: 'customer_tokens', where: { token_hash: hash }, limit: 1 });
      const row = listed.items[0];
      if (row) {
        const got = (await sdk.plugins.call({
          plugin: 'customers',
          service: 'get_customer',
          input: { customer_id: String(row.customer_id) },
        })) as { customer: CustomerView };
        if (got.customer.email_verified_at) return reply(200, { verified: true });
      }
    }
    throw error;
  }
}

export async function requestEmailVerification(request: RouteRequest, ctx: PluginContext) {
  const sdk = sdkOf(ctx);
  const customerId = actorIdOf(request);
  const got = (await sdk.plugins.call({
    plugin: 'customers',
    service: 'get_customer',
    input: { customer_id: customerId },
  })) as { customer: CustomerView };
  if (got.customer.email_verified_at) return reply(200, { already_verified: true });
  const ok = await queueVerificationMail(ctx, got.customer);
  if (!ok) throw fail('unavailable', 'could not queue the verification email');
  return reply(202, { ok: true });
}

export async function pruneTokensJob(_input: Record<string, Plain> | null, ctx: PluginContext) {
  return pruneTokens(ctx);
}

export async function pruneTokensService(input: Record<string, Plain> | null, ctx: PluginContext) {
  const nowIso = input && typeof input.now === 'string' ? input.now : undefined;
  return pruneTokens(ctx, nowIso);
}
