import type { Plain, PluginContext } from '#sdk';
import { asRecord, EVENT_RE, fail, LOCALE_RE, mapDataError, type Row, textSetting } from './common.ts';
import { SAMPLE_VARS } from './defaults.ts';
import { ensureSeeded } from './queue.ts';
import { renderBuiltin, renderWithSlot, type TemplateFields, tagNamesIn, validateTemplate } from './render.ts';

const SUBJECT_MAX = 300;
const BODY_MAX = 50_000;
const MAX_VAR_KEYS = 50;
const MAX_VAR_STRING = 2000;
const MAX_VAR_DEPTH = 3;

function eventNameOf(raw: unknown): string {
  if (typeof raw !== 'string' || !EVENT_RE.test(raw)) throw fail('bad_input', 'event_name is not valid');
  return raw;
}

function localeOf(raw: unknown): string {
  const value = typeof raw === 'string' && raw !== '' ? raw : 'en';
  if (!LOCALE_RE.test(value)) throw fail('bad_input', 'locale is not valid');
  return value;
}

function parseLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return 50;
  const n = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(n) || n < 1) throw fail('bad_input', 'limit must be a positive integer');
  return Math.min(n, 100);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateVarsObject(vars: unknown, depth = 0): asserts vars is Record<string, unknown> {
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
      validateVarsObject(value, depth + 1);
      continue;
    }
    throw fail('bad_input', `vars.${key} must be a scalar or nested plain object`);
  }
}

function requireText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw fail('bad_input', `${field} must be a non-empty string`);
  }
  if (value.length > max) throw fail('bad_input', `${field} exceeds ${max} characters`);
  return value;
}

function validateTemplateFields(fields: TemplateFields): void {
  const problems = [
    ...validateTemplate(fields.subject).map((p) => `subject: ${p}`),
    ...validateTemplate(fields.body_html).map((p) => `body_html: ${p}`),
    ...validateTemplate(fields.body_text).map((p) => `body_text: ${p}`),
  ];
  if (fields.body_text.trim() === '') problems.push('body_text must be non-empty');
  if (problems.length > 0) throw fail('bad_input', 'template is not valid', { problems });
}

function templateView(row: Row) {
  return {
    id: String(row.id),
    locale: String(row.locale),
    event_name: String(row.event_name),
    subject: String(row.subject),
    body_html: String(row.body_html),
    body_text: String(row.body_text),
    is_default: Boolean(row.is_default),
    version: Number(row.version),
    updated_at: String(row.updated_at),
  };
}

async function loadTemplate(ctx: PluginContext, eventName: string, locale: string): Promise<Row | null> {
  const page = await ctx.sdk.data.list({
    table: 'notification_templates',
    where: { locale, event_name: eventName },
    limit: 1,
  });
  return page.items.length > 0 ? (page.items[0] as Row) : null;
}

async function renderPreview(
  ctx: PluginContext,
  template: TemplateFields,
  vars: Record<string, unknown>,
): Promise<{ rendered: TemplateFields; engine: string; warning: string | null }> {
  const engine = await textSetting(ctx, 'template_engine', 'builtin');
  if (engine === 'slot') {
    try {
      return { rendered: await renderWithSlot(ctx, template, vars), engine: 'slot', warning: null };
    } catch {
      return { rendered: renderBuiltin(template, vars), engine: 'builtin', warning: 'engine_fallback' };
    }
  }
  return { rendered: renderBuiltin(template, vars), engine: 'builtin', warning: null };
}

export async function listTemplates(request: Record<string, Plain>, ctx: PluginContext) {
  await ensureSeeded(ctx);
  const query = asRecord(request?.query) ?? {};
  const limit = parseLimit(query.limit);
  const cursor = typeof query.cursor === 'string' && query.cursor !== '' ? query.cursor : undefined;
  const where: Record<string, string> = {};
  if (typeof query.event_name === 'string' && query.event_name !== '') {
    where.event_name = eventNameOf(query.event_name);
  }
  if (typeof query.locale === 'string' && query.locale !== '') {
    where.locale = localeOf(query.locale);
  }
  const page = await ctx.sdk.data.list({
    table: 'notification_templates',
    ...(Object.keys(where).length > 0 ? { where } : {}),
    limit,
    ...(cursor !== undefined ? { cursor } : {}),
    order_by: { column: 'id', direction: 'asc' },
  });
  return {
    status: 200,
    body: {
      items: (page.items as Row[]).map(templateView),
      next_cursor: page.next_cursor ?? null,
    },
  };
}

export async function getTemplate(request: Record<string, Plain>, ctx: PluginContext) {
  await ensureSeeded(ctx);
  const params = asRecord(request?.params) ?? {};
  const query = asRecord(request?.query) ?? {};
  const eventName = eventNameOf(params.event_name);
  const locale = localeOf(query.locale);
  const row = await loadTemplate(ctx, eventName, locale);
  if (row === null) throw fail('not_found', 'template was not found');
  return { status: 200, body: templateView(row) };
}

export async function upsertTemplate(request: Record<string, Plain>, ctx: PluginContext) {
  await ensureSeeded(ctx);
  const params = asRecord(request?.params) ?? {};
  const body = asRecord(request?.body);
  if (body === null) throw fail('bad_input', 'body must be an object');
  const allowed = new Set(['subject', 'body_html', 'body_text', 'locale', 'expected_version']);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) throw fail('bad_input', `unknown field ${key}`);
  }
  const eventName = eventNameOf(params.event_name);
  const locale = localeOf(body.locale);
  const fields: TemplateFields = {
    subject: requireText(body.subject, 'subject', SUBJECT_MAX),
    body_html: requireText(body.body_html, 'body_html', BODY_MAX),
    body_text: requireText(body.body_text, 'body_text', BODY_MAX),
  };
  validateTemplateFields(fields);

  const existing = await loadTemplate(ctx, eventName, locale);
  if (existing === null) {
    const inserted = await ctx.sdk.data.insert({
      table: 'notification_templates',
      row: {
        locale,
        event_name: eventName,
        subject: fields.subject,
        body_html: fields.body_html,
        body_text: fields.body_text,
        is_default: false,
      },
    });
    return { status: 201, body: templateView(inserted as Row) };
  }

  const expected = typeof body.expected_version === 'number' ? body.expected_version : Number(existing.version);
  try {
    const updated = await ctx.sdk.data.update({
      table: 'notification_templates',
      id: String(existing.id),
      patch: {
        subject: fields.subject,
        body_html: fields.body_html,
        body_text: fields.body_text,
      },
      expected_version: expected,
    });
    return { status: 200, body: templateView(updated as Row) };
  } catch (error) {
    mapDataError(error);
  }
}

export async function deleteTemplate(request: Record<string, Plain>, ctx: PluginContext) {
  await ensureSeeded(ctx);
  const params = asRecord(request?.params) ?? {};
  const query = asRecord(request?.query) ?? {};
  const eventName = eventNameOf(params.event_name);
  const locale = localeOf(query.locale);
  const existing = await loadTemplate(ctx, eventName, locale);
  if (existing === null) throw fail('not_found', 'template was not found');
  await ctx.sdk.data.delete({ table: 'notification_templates', id: String(existing.id) });
  return { status: 200, body: { deleted: true } };
}

export async function previewTemplate(request: Record<string, Plain>, ctx: PluginContext) {
  await ensureSeeded(ctx);
  const params = asRecord(request?.params) ?? {};
  const body = asRecord(request?.body) ?? {};
  const eventName = eventNameOf(params.event_name);
  const locale = localeOf(body.locale);
  const overrideSubject = body.subject;
  const overrideHtml = body.body_html;
  const overrideText = body.body_text;
  const hasOverride = overrideSubject !== undefined || overrideHtml !== undefined || overrideText !== undefined;

  let template: TemplateFields;
  if (hasOverride) {
    template = {
      subject: requireText(overrideSubject, 'subject', SUBJECT_MAX),
      body_html: requireText(overrideHtml, 'body_html', BODY_MAX),
      body_text: requireText(overrideText, 'body_text', BODY_MAX),
    };
    validateTemplateFields(template);
  } else {
    const existing = await loadTemplate(ctx, eventName, locale);
    if (existing === null) throw fail('not_found', 'template was not found');
    template = {
      subject: String(existing.subject),
      body_html: String(existing.body_html),
      body_text: String(existing.body_text),
    };
  }

  const extra = body.vars === undefined ? {} : body.vars;
  validateVarsObject(extra);
  const sample = SAMPLE_VARS[eventName] ?? {};
  const vars: Record<string, unknown> = { ...sample, ...extra };
  if (typeof vars.store_name !== 'string' || vars.store_name === '') {
    vars.store_name = await textSetting(ctx, 'store_name', '');
  }

  const { rendered, engine } = await renderPreview(ctx, template, vars);
  const tags = [
    ...new Set([...tagNamesIn(template.subject), ...tagNamesIn(template.body_html), ...tagNamesIn(template.body_text)]),
  ];
  const missing_variables = tags.filter((name) => {
    const parts = name.split('.');
    let current: unknown = vars;
    for (const part of parts) {
      if (current === null || typeof current !== 'object' || Array.isArray(current)) return true;
      current = (current as Record<string, unknown>)[part];
    }
    return current === undefined || current === null;
  });

  return {
    status: 200,
    body: {
      subject: rendered.subject,
      body_html: rendered.body_html,
      body_text: rendered.body_text,
      engine,
      missing_variables,
    },
  };
}
