import type { Plain, PluginContext } from '#sdk';
import { asRecord, EMAIL_RE, EVENT_RE, fail, LOCALE_RE, numberSetting, type Row, textSetting } from './common.ts';
import { DEFAULT_TEMPLATES, SEED_VERSION } from './defaults.ts';
import { escapeHtml, formatMinor, renderBuiltin, renderWithSlot, type TemplateFields } from './render.ts';

const MAX_VAR_KEYS = 50;
const MAX_VAR_STRING = 2000;
const MAX_VAR_DEPTH = 3;
const MAX_REDACT_FIELDS = 10;
const MAX_ID_LEN = 200;
const MAX_SHIPPING_FIELD = 500;

export async function ensureSeeded(ctx: PluginContext): Promise<void> {
  const marker = await ctx.sdk.data.list({ table: 'template_seed', limit: 1 });
  if (marker.items.length > 0) return;

  const operations = [
    {
      op: 'insert_if_absent' as const,
      table: 'template_seed',
      key: ['seed_version'],
      row: { seed_version: SEED_VERSION },
    },
    ...DEFAULT_TEMPLATES.map((template) => ({
      op: 'insert_if_absent' as const,
      table: 'notification_templates',
      key: ['locale', 'event_name'],
      row: {
        locale: 'en',
        event_name: template.event_name,
        subject: template.subject,
        body_html: template.body_html,
        body_text: template.body_text,
        is_default: true,
      },
    })),
  ];
  await ctx.sdk.data.batch({ operations });
}

async function findTemplate(
  ctx: PluginContext,
  requested: string,
  eventName: string,
): Promise<{ row: Row; locale: string } | null> {
  const storeDefault = await textSetting(ctx, 'default_locale', 'en');
  const locales: string[] = [];
  for (const candidate of [requested, storeDefault, 'en']) {
    if (!LOCALE_RE.test(candidate)) continue;
    if (!locales.includes(candidate)) locales.push(candidate);
  }
  for (const locale of locales) {
    const page = await ctx.sdk.data.list({
      table: 'notification_templates',
      where: { locale, event_name: eventName },
      limit: 1,
    });
    if (page.items.length > 0) {
      return { row: page.items[0] as Row, locale };
    }
  }
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateVars(vars: unknown, depth = 0): asserts vars is Record<string, unknown> {
  if (!isPlainObject(vars)) throw fail('bad_input', 'vars must be a plain object');
  if (depth > MAX_VAR_DEPTH) throw fail('bad_input', 'vars nesting exceeds depth 3');
  const keys = Object.keys(vars);
  if (keys.length > MAX_VAR_KEYS) throw fail('bad_input', 'vars may have at most 50 keys');
  for (const key of keys) {
    const value = vars[key];
    if (typeof value === 'string') {
      if (value.length > MAX_VAR_STRING) throw fail('bad_input', `vars.${key} exceeds 2000 characters`);
      continue;
    }
    if (typeof value === 'number' || typeof value === 'boolean') continue;
    if (isPlainObject(value)) {
      validateVars(value, depth + 1);
      continue;
    }
    throw fail('bad_input', `vars.${key} must be a scalar or nested plain object`);
  }
}

function parseIsoFuture(value: unknown, now: Date): string {
  if (typeof value !== 'string' || value === '') throw fail('bad_input', 'redact_after must be an ISO instant');
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw fail('bad_input', 'redact_after must be an ISO instant');
  if (parsed <= now.getTime()) throw fail('bad_input', 'redact_after must be in the future');
  return new Date(parsed).toISOString();
}

async function resolveCustomerId(ctx: PluginContext, email: string, provided: string | null): Promise<string | null> {
  if (provided !== null) return provided;
  try {
    const result = (await ctx.sdk.plugins.call({
      plugin: 'customers',
      service: 'find_by_email',
      input: { email },
    })) as { customer?: { id?: unknown } | null };
    const id = result?.customer?.id;
    return typeof id === 'string' && id !== '' ? id : null;
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === 'not_found') return null;
    throw error;
  }
}

export type QueueArgs = {
  event_name: string;
  recipient_email: string;
  locale?: string;
  vars: Record<string, unknown>;
  redactable_fields?: string[];
  redact_after?: string;
  customer_id?: string;
  idempotency_key?: string;
};

export async function queueNotification(
  ctx: PluginContext,
  args: QueueArgs,
): Promise<{ queued: true; outbox_id: string; replayed: boolean; body_null: boolean }> {
  await ensureSeeded(ctx);

  const eventName = args.event_name;
  if (typeof eventName !== 'string' || !EVENT_RE.test(eventName)) {
    throw fail('bad_input', 'event_name is not valid');
  }

  if (typeof args.recipient_email !== 'string') throw fail('bad_input', 'recipient_email must be a string');
  const recipientEmail = args.recipient_email.trim();
  if (recipientEmail.length < 3 || recipientEmail.length > 254 || !EMAIL_RE.test(recipientEmail)) {
    throw fail('bad_input', 'recipient_email is not valid');
  }

  const locale =
    args.locale === undefined || args.locale === null ? await textSetting(ctx, 'default_locale', 'en') : args.locale;
  if (typeof locale !== 'string' || !LOCALE_RE.test(locale)) {
    throw fail('bad_input', 'locale is not valid');
  }

  validateVars(args.vars);
  const vars: Record<string, unknown> = { ...args.vars };
  if (typeof vars.store_name !== 'string' || vars.store_name === '') {
    vars.store_name = await textSetting(ctx, 'store_name', '');
  }

  const redactable =
    args.redactable_fields === undefined || args.redactable_fields === null ? null : args.redactable_fields;
  if (redactable !== null) {
    if (!Array.isArray(redactable) || redactable.length > MAX_REDACT_FIELDS) {
      throw fail('bad_input', 'redactable_fields must be an array of at most 10 names');
    }
    for (const name of redactable) {
      if (typeof name !== 'string' || !Object.hasOwn(vars, name)) {
        throw fail('bad_input', `redactable field ${String(name)} is missing from vars`);
      }
      const value = vars[name];
      if ((typeof value !== 'string' && typeof value !== 'number') || String(value).length < 8) {
        throw fail('bad_input', `redactable field ${name} must be at least 8 characters`);
      }
    }
  }

  const now = new Date();
  let redactAfter: string | null = null;
  if (args.redact_after !== undefined && args.redact_after !== null) {
    if (redactable === null) throw fail('bad_input', 'redact_after requires redactable_fields');
    redactAfter = parseIsoFuture(args.redact_after, now);
  }

  let customerId: string | null = null;
  if (args.customer_id !== undefined && args.customer_id !== null) {
    if (typeof args.customer_id !== 'string' || args.customer_id.length > MAX_ID_LEN) {
      throw fail('bad_input', 'customer_id is not valid');
    }
    customerId = args.customer_id;
  }
  customerId = await resolveCustomerId(ctx, recipientEmail, customerId);

  let idempotencyKey: string | null = null;
  if (args.idempotency_key !== undefined && args.idempotency_key !== null) {
    if (typeof args.idempotency_key !== 'string' || args.idempotency_key.length > MAX_ID_LEN) {
      throw fail('bad_input', 'idempotency_key is not valid');
    }
    idempotencyKey = args.idempotency_key;
  }

  const recipientHash = await ctx.sdk.crypto.sha256({
    data_text: recipientEmail.toLowerCase(),
  });

  const retentionDays = await numberSetting(ctx, 'outbox_retention_days', 30);
  const pruneAfter = new Date(now.getTime() + Math.max(0, retentionDays) * 86_400_000).toISOString();
  const nowIso = now.toISOString();

  const found = await findTemplate(ctx, locale, eventName);
  if (found === null) {
    await ctx.sdk.audit.record({
      action: 'notification.template_missing',
      target: eventName,
      details: { locale },
    });
    const row = await insertOutbox(ctx, {
      event_name: eventName,
      locale,
      recipient_email: recipientEmail,
      customer_id: customerId,
      recipient_hash: recipientHash,
      idempotency_key: idempotencyKey,
      subject: null,
      body_html: null,
      body_text: null,
      body_null: true,
      warning: 'template_not_found',
      status: 'pending',
      attempt: 0,
      next_attempt_at: null,
      sent_at: null,
      error: null,
      provider_message_id: null,
      redact_values: null,
      redact_after: null,
      redacted_at: null,
      prune_after: pruneAfter,
      erased_at: null,
    });
    return { queued: true, outbox_id: row.outbox_id, replayed: row.replayed, body_null: true };
  }

  const template: TemplateFields = {
    subject: String(found.row.subject),
    body_html: String(found.row.body_html),
    body_text: String(found.row.body_text),
  };

  const engine = await textSetting(ctx, 'template_engine', 'builtin');
  let rendered: TemplateFields;
  let warning: string | null = null;
  if (engine === 'slot') {
    try {
      rendered = await renderWithSlot(ctx, template, vars);
    } catch {
      rendered = renderBuiltin(template, vars);
      warning = 'engine_fallback';
    }
  } else {
    rendered = renderBuiltin(template, vars);
  }

  let redactValues: string[] | null = null;
  let storedRedactAfter: string | null = null;
  if (redactable !== null) {
    redactValues = redactable.map((name) => escapeHtml(String(vars[name])));
    const maxHours = await numberSetting(ctx, 'redact_max_hours', 24);
    const ceiling = new Date(now.getTime() + Math.max(0, maxHours) * 3_600_000).getTime();
    const requested = redactAfter === null ? ceiling : Date.parse(redactAfter);
    storedRedactAfter = new Date(Math.min(requested, ceiling)).toISOString();
  }

  const row = await insertOutbox(ctx, {
    event_name: eventName,
    locale: found.locale,
    recipient_email: recipientEmail,
    customer_id: customerId,
    recipient_hash: recipientHash,
    idempotency_key: idempotencyKey,
    subject: rendered.subject,
    body_html: rendered.body_html,
    body_text: rendered.body_text,
    body_null: false,
    warning,
    status: 'pending',
    attempt: 0,
    next_attempt_at: nowIso,
    sent_at: null,
    error: null,
    provider_message_id: null,
    redact_values: redactValues,
    redact_after: storedRedactAfter,
    redacted_at: null,
    prune_after: pruneAfter,
    erased_at: null,
  });
  return { queued: true, outbox_id: row.outbox_id, replayed: row.replayed, body_null: false };
}

async function insertOutbox(
  ctx: PluginContext,
  row: Record<string, Plain>,
): Promise<{ outbox_id: string; replayed: boolean }> {
  if (typeof row.idempotency_key === 'string' && row.idempotency_key !== '') {
    const result = await ctx.sdk.data.insert_if_absent({
      table: 'notification_outbox',
      key: ['idempotency_key'],
      row,
    });
    return { outbox_id: String(result.row.id), replayed: !result.inserted };
  }
  const inserted = await ctx.sdk.data.insert({ table: 'notification_outbox', row });
  return { outbox_id: String(inserted.id), replayed: false };
}

export async function queueNotificationService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const obj = asRecord(input);
  if (obj === null) throw fail('bad_input', 'queue_notification input must be an object');
  const vars = obj.vars;
  if (!isPlainObject(vars)) throw fail('bad_input', 'vars must be a plain object');
  return queueNotification(ctx, {
    event_name: String(obj.event_name ?? ''),
    recipient_email: String(obj.recipient_email ?? ''),
    locale: typeof obj.locale === 'string' ? obj.locale : undefined,
    vars,
    redactable_fields: Array.isArray(obj.redactable_fields) ? (obj.redactable_fields as string[]) : undefined,
    redact_after: typeof obj.redact_after === 'string' ? obj.redact_after : undefined,
    customer_id: typeof obj.customer_id === 'string' ? obj.customer_id : undefined,
    idempotency_key: typeof obj.idempotency_key === 'string' ? obj.idempotency_key : undefined,
  }) as Promise<Plain>;
}

export function orderVars(order: {
  id: string;
  number: string;
  currency: string;
  total: string;
}): Record<string, string> {
  return {
    order_number: order.number,
    order_id: order.id,
    currency: order.currency,
    total_display: formatMinor(order.total, order.currency),
  };
}

function shippingField(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.length > MAX_SHIPPING_FIELD ? value.slice(0, MAX_SHIPPING_FIELD) : value;
}

async function loadOrderView(
  ctx: PluginContext,
  orderId: string,
): Promise<{
  id: string;
  number: string;
  email: string | null;
  customer_id: string | null;
  currency: string;
  total: string;
}> {
  const view = (await ctx.sdk.plugins.call({
    plugin: 'orders',
    service: 'get_order_notification_view',
    input: { order_id: orderId },
  })) as { order?: Record<string, unknown> };
  const order = view?.order;
  if (!isPlainObject(order)) throw fail('not_found', 'order view was not found');
  return {
    id: String(order.id ?? ''),
    number: String(order.number ?? ''),
    email: typeof order.email === 'string' ? order.email : null,
    customer_id: typeof order.customer_id === 'string' ? order.customer_id : null,
    currency: String(order.currency ?? ''),
    total: String(order.total ?? '0'),
  };
}

export async function onOrderPlaced(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const obj = asRecord(input);
  const orderId = obj?.order_id;
  if (typeof orderId !== 'string' || orderId === '') throw fail('bad_input', 'order_id is required');
  const order = await loadOrderView(ctx, orderId);
  if (order.email === null) {
    await ctx.sdk.audit.record({
      action: 'notification.no_recipient',
      target: orderId,
      details: { event_name: 'order.placed' },
    });
    return { queued: false };
  }
  return queueNotification(ctx, {
    event_name: 'order.placed',
    recipient_email: order.email,
    vars: orderVars(order),
    customer_id: order.customer_id ?? undefined,
    idempotency_key: `order.placed:${orderId}`,
  });
}

export async function onOrderShipped(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const obj = asRecord(input);
  const orderId = obj?.order_id;
  if (typeof orderId !== 'string' || orderId === '') throw fail('bad_input', 'order_id is required');
  const fulfillmentId = typeof obj?.fulfillment_id === 'string' ? obj.fulfillment_id : null;
  const order = await loadOrderView(ctx, orderId);
  if (order.email === null) {
    await ctx.sdk.audit.record({
      action: 'notification.no_recipient',
      target: orderId,
      details: { event_name: 'order.shipped' },
    });
    return { queued: false };
  }
  return queueNotification(ctx, {
    event_name: 'order.shipped',
    recipient_email: order.email,
    vars: {
      ...orderVars(order),
      tracking_number: shippingField(obj?.tracking_number),
      carrier: shippingField(obj?.carrier),
      tracking_url: shippingField(obj?.tracking_url),
    },
    customer_id: order.customer_id ?? undefined,
    idempotency_key: `order.shipped:${fulfillmentId ?? orderId}`,
  });
}
