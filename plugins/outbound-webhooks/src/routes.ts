import type { Plain, PluginContext } from '#sdk';
import { type Row, SUBSCRIBED_EVENTS, WEBHOOK_API_VERSION } from './pipeline.ts';
import { validateEndpointUrl } from './urls.ts';

const MAX_ENDPOINTS_PER_STORE = 50;
const ALLOWED_EVENTS: ReadonlySet<string> = new Set(SUBSCRIBED_EVENTS);

function fail(code: string, message: string, details: Record<string, Plain> | null = null): Error {
  return Object.assign(new Error(message), { code, details });
}

function asRecord(input: unknown): Record<string, unknown> | null {
  if (input !== null && typeof input === 'object' && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  return null;
}

function onlyKeys(obj: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const allow = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!allow.has(key)) throw fail('bad_input', `unknown field ${key} in ${label}`, { field: key });
  }
}

function textOf(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw fail('bad_input', `${field} must be a non-empty string`, { field });
  }
  return value;
}

function parseEventTypes(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) {
    throw fail('bad_input', 'event_types must be a non-empty list of subscribed events', { field: 'event_types' });
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !ALLOWED_EVENTS.has(item)) {
      throw fail('bad_input', `unsupported webhook event type: ${String(item)}`, {
        field: 'event_types',
        event_type: String(item),
      });
    }
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function parseDescription(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' || raw.length > 500) {
    throw fail('bad_input', 'description must be null or a string of at most 500 characters', {
      field: 'description',
    });
  }
  return raw;
}

function parseLimit(raw: unknown, fallback = 50): number {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 200) {
    throw fail('bad_input', 'limit must be an integer between 1 and 200', { field: 'limit' });
  }
  return n;
}

function parseCursor(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || raw.length > 500) {
    throw fail('bad_input', 'cursor must be a string', { field: 'cursor' });
  }
  return raw;
}

function hostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return 'unknown';
  }
}

function endpointView(row: Row): Record<string, Plain> {
  return {
    id: row.id,
    url: String(row.url),
    description: row.description === null ? null : String(row.description),
    event_types: row.event_types as Plain,
    active: Boolean(row.active),
    api_version: String(row.api_version),
    disabled_at: row.disabled_at === null ? null : String(row.disabled_at),
    disabled_reason: row.disabled_reason === null ? null : String(row.disabled_reason),
    version: row.version,
    created_at: row.created_at,
  };
}

export async function createEndpoint(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(request.body);
  if (!body) throw fail('bad_input', 'request body must be an object');
  onlyKeys(body, ['url', 'event_types', 'description'], 'body');

  const check = validateEndpointUrl(body.url);
  if (!check.ok) throw fail('bad_input', `invalid webhook url: ${check.reason}`, { reason: check.reason });

  const eventTypes = parseEventTypes(body.event_types);
  const description = parseDescription(body.description);

  const existing = await ctx.sdk.data.list({ table: 'webhook_endpoints', limit: MAX_ENDPOINTS_PER_STORE + 1 });
  if (existing.items.length >= MAX_ENDPOINTS_PER_STORE) {
    throw fail('conflict', 'maximum number of webhook endpoints reached for this store', {
      reason: 'endpoint_limit',
    });
  }

  let created: Row;
  try {
    created = await ctx.sdk.data.insert({
      table: 'webhook_endpoints',
      row: {
        url: check.url,
        description,
        event_types: eventTypes,
        active: true,
        api_version: WEBHOOK_API_VERSION,
        disabled_at: null,
        disabled_reason: null,
      },
    });
  } catch (err) {
    if ((err as { code?: string }).code === 'conflict') {
      throw fail('conflict', 'a webhook endpoint with this url already exists', { reason: 'duplicate_url' });
    }
    throw err;
  }

  await ctx.sdk.audit.record({
    action: 'webhook.endpoint_created',
    target: created.id,
    details: { host: check.host },
  });

  return { status: 201, body: { endpoint: endpointView(created) } };
}

export async function listEndpoints(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const query = asRecord(request.query) ?? {};
  const limit = parseLimit(query.limit, 50);
  const cursor = parseCursor(query.cursor);
  const page = await ctx.sdk.data.list({
    table: 'webhook_endpoints',
    limit,
    cursor,
  });
  return {
    status: 200,
    body: {
      items: page.items.map(endpointView),
      next_cursor: page.next_cursor,
    },
  };
}

export async function updateEndpoint(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request.params) ?? {};
  const id = textOf(params.id, 'id');
  const body = asRecord(request.body);
  if (!body) throw fail('bad_input', 'request body must be an object');
  onlyKeys(body, ['url', 'event_types', 'description', 'expected_version'], 'body');

  const expectedVersion = body.expected_version;
  if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
    throw fail('bad_input', 'expected_version must be a positive integer', { field: 'expected_version' });
  }

  const patch: Record<string, Plain> = {};
  if ('url' in body) {
    const check = validateEndpointUrl(body.url);
    if (!check.ok) throw fail('bad_input', `invalid webhook url: ${check.reason}`, { reason: check.reason });
    patch.url = check.url;
  }
  if ('event_types' in body) {
    patch.event_types = parseEventTypes(body.event_types);
  }
  if ('description' in body) {
    patch.description = parseDescription(body.description);
  }
  if (Object.keys(patch).length === 0) {
    throw fail('bad_input', 'at least one updatable field is required');
  }

  let updated: Row;
  try {
    updated = await ctx.sdk.data.update({
      table: 'webhook_endpoints',
      id,
      patch,
      expected_version: expectedVersion,
    });
  } catch (err) {
    if ((err as { code?: string }).code === 'conflict') {
      throw fail('conflict', 'a webhook endpoint with this url already exists', { reason: 'duplicate_url' });
    }
    throw err;
  }

  await ctx.sdk.audit.record({
    action: 'webhook.endpoint_updated',
    target: updated.id,
    details: { host: hostOf(String(updated.url)) },
  });

  return { status: 200, body: { endpoint: endpointView(updated) } };
}

export async function deleteEndpoint(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request.params) ?? {};
  const id = textOf(params.id, 'id');
  const existing = await ctx.sdk.data.get({ table: 'webhook_endpoints', id });
  await ctx.sdk.data.delete({ table: 'webhook_endpoints', id });
  await ctx.sdk.audit.record({
    action: 'webhook.endpoint_deleted',
    target: id,
    details: { host: hostOf(String(existing.url)) },
  });
  return { status: 200, body: { deleted: true } };
}

export async function enableEndpoint(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request.params) ?? {};
  const id = textOf(params.id, 'id');
  let endpoint = await ctx.sdk.data.get({ table: 'webhook_endpoints', id });

  if (endpoint.active !== true || endpoint.disabled_at !== null || endpoint.disabled_reason !== null) {
    try {
      endpoint = await ctx.sdk.data.update({
        table: 'webhook_endpoints',
        id,
        patch: { active: true, disabled_at: null, disabled_reason: null },
        expected_version: endpoint.version,
      });
    } catch (err) {
      if ((err as { code?: string }).code !== 'version_conflict') throw err;
      endpoint = await ctx.sdk.data.get({ table: 'webhook_endpoints', id });
      if (endpoint.active !== true) {
        endpoint = await ctx.sdk.data.update({
          table: 'webhook_endpoints',
          id,
          patch: { active: true, disabled_at: null, disabled_reason: null },
          expected_version: endpoint.version,
        });
      }
    }
  }

  const nowIso = new Date().toISOString();
  let released = 0;
  for (;;) {
    const held = await ctx.sdk.data.list({
      table: 'webhook_deliveries',
      where: { endpoint_id: id, status: 'held' },
      limit: 50,
    });
    if (held.items.length === 0) break;
    await ctx.sdk.data.batch({
      operations: held.items.map((row) => ({
        op: 'update' as const,
        table: 'webhook_deliveries',
        id: row.id,
        expected_version: row.version,
        patch: { status: 'pending', next_attempt_at: nowIso },
      })),
    });
    released += held.items.length;
  }

  await ctx.sdk.audit.record({
    action: 'webhook.endpoint_enabled',
    target: id,
    details: { host: hostOf(String(endpoint.url)) },
  });

  return { status: 200, body: { endpoint: endpointView(endpoint), released } };
}
