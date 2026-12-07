import type { Plain, PluginContext } from '#sdk';

export type Row = { id: string; version: number; [column: string]: unknown };

export type AccountsSdk = {
  data: {
    get(input: Record<string, unknown>): Promise<Row>;
    list(input: Record<string, unknown>): Promise<{ items: Row[]; next_cursor: string | null }>;
    insert(input: Record<string, unknown>): Promise<Row>;
    insert_if_absent(input: Record<string, unknown>): Promise<{ inserted: boolean; row: Row }>;
    update(input: Record<string, unknown>): Promise<Row>;
    delete(input: Record<string, unknown>): Promise<unknown>;
    batch(input: { operations: Record<string, unknown>[] }): Promise<{ results: unknown[] }>;
    adjust(input: Record<string, unknown>): Promise<Row>;
  };
  settings: { get(key: string): Promise<string | number | boolean | null> };
  events: {
    emit(name: string, payload?: Plain): Promise<unknown>;
    on(name: string, handler: string): Promise<null>;
  };
  audit: { record(input: { action: string; target?: string; details?: Plain }): Promise<unknown> };
  crypto: {
    password_hash(input: { password: string }): Promise<{ hash: string }>;
    password_verify(input: { password: string; hash: string }): Promise<{ ok: boolean; needs_rehash: boolean }>;
    random_bytes(input: { length: number }): Promise<string>;
    sha256(input: { data_text: string }): Promise<string>;
    compare(input: { a: string; b: string }): Promise<boolean>;
  };
  sessions: {
    issue_customer(input: {
      customer_id: string;
      ttl_seconds?: number;
    }): Promise<{ session_id: string; set_cookie: string; expires_at: string }>;
    revoke_customer(
      input: { session_id: string } | { customer_id: string; except_session_id?: string },
    ): Promise<{ revoked: number; clear_cookie: string }>;
  };
  plugins: { call(input: { plugin: string; service: string; input?: Plain }): Promise<Plain> };
};

export type RouteRequest = {
  method?: string;
  path?: string;
  params?: Record<string, string>;
  query?: Record<string, unknown>;
  headers?: Record<string, string>;
  body?: unknown;
  actor?: { type?: string; id?: string; session_id?: string };
};

export type CustomerView = {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  status?: string;
  email_verified_at: string | null;
  marketing_opt_in: boolean | null;
};

export function fail(code: string, message: string, details: Record<string, Plain> | null = null): Error {
  return Object.assign(new Error(message), { code, details });
}

export const isCode = (error: unknown, ...codes: string[]): boolean =>
  codes.includes((error as { code?: string } | null)?.code ?? '');

export function reply(
  status: number,
  body: Plain,
  headers?: Record<string, string>,
): { status: number; body: Plain; headers?: Record<string, string> } {
  return headers ? { status, body, headers } : { status, body };
}

export function bodyOf(request: RouteRequest): Record<string, unknown> {
  if (request.body === undefined || request.body === null) return {};
  if (typeof request.body !== 'object' || Array.isArray(request.body)) {
    throw fail('bad_input', 'body must be an object');
  }
  return request.body as Record<string, unknown>;
}

export function onlyKeys(body: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw fail('bad_input', `unknown field ${key}`);
  }
}

export function actorOf(request: RouteRequest): { type: 'customer'; id: string; session_id?: string } {
  const actor = request.actor;
  if (actor?.type !== 'customer' || typeof actor.id !== 'string' || actor.id === '') {
    throw fail('unauthenticated', 'a customer session is required');
  }
  return {
    type: 'customer',
    id: actor.id,
    ...(typeof actor.session_id === 'string' ? { session_id: actor.session_id } : {}),
  };
}

export function actorIdOf(request: RouteRequest): string {
  return actorOf(request).id;
}

export function emailOf(value: unknown): string {
  if (typeof value !== 'string') throw fail('bad_input', 'email must be text');
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 254) throw fail('bad_input', 'email length is invalid');
  const at = email.indexOf('@');
  if (at <= 0 || at !== email.lastIndexOf('@') || at === email.length - 1) {
    throw fail('bad_input', 'email must contain one at-sign');
  }
  return email;
}

export function safeCustomer(customer: CustomerView): Plain {
  return {
    id: customer.id,
    email: customer.email,
    first_name: customer.first_name,
    last_name: customer.last_name,
    phone: customer.phone,
    marketing_opt_in: customer.marketing_opt_in,
  };
}

export function base64url(text: string): string {
  return text.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export async function numberSetting(ctx: PluginContext, key: string, fallback: number): Promise<number> {
  const value = await ctx.sdk.settings.get(key);
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function now(): Date {
  return new Date();
}

export function sdkOf(ctx: PluginContext): AccountsSdk {
  return ctx.sdk as unknown as AccountsSdk;
}
