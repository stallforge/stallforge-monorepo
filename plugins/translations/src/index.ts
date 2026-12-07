import type { Plain, PluginContext, PluginModule } from '#sdk';
import { canonicalLocale, localeChain, preferredLocale, resolveFields, type StoredTranslation } from './chain.ts';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const TABLE = 'translations';
const ENTITY_TYPE = /^[a-z][a-z0-9_-]{0,40}$/;
const ENTITY_ID = /^[A-Za-z0-9_-]{1,200}$/;
const FIELD = /^[a-z][a-z0-9_]{0,60}$/;
const MAX_CONTENT = 20000;
const PUT_FIELDS = ['entity_type', 'entity_id', 'locale', 'field', 'content'];

const fail = (code: string, message: string, details?: Record<string, Plain>, cause?: unknown) =>
  Object.assign(new Error(message, cause === undefined ? undefined : { cause }), {
    code,
    ...(details ? { details } : {}),
  });

function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

function readEntityType(value: unknown): string {
  if (typeof value !== 'string' || !ENTITY_TYPE.test(value)) {
    throw fail('bad_input', 'entity_type must be a short lowercase identifier');
  }
  return value;
}

function readEntityId(value: unknown): string {
  if (typeof value !== 'string' || !ENTITY_ID.test(value)) {
    throw fail('bad_input', 'entity_id must be 1 to 200 characters from letters, digits, underscore and dash');
  }
  return value;
}

function readField(value: unknown): string {
  if (typeof value !== 'string' || !FIELD.test(value)) {
    throw fail('bad_input', 'field must be a short lowercase identifier');
  }
  return value;
}

function readContent(value: unknown): string {
  if (typeof value !== 'string' || value === '' || value.length > MAX_CONTENT) {
    throw fail('bad_input', 'content must be a non-empty string of at most 20000 characters');
  }
  return value;
}

async function storeDefault(ctx: PluginContext): Promise<string | null> {
  return canonicalLocale(await ctx.sdk.settings.get('default_locale'));
}

async function rowsFor(ctx: PluginContext, entityType: string, entityId: string, chain: string[]) {
  const out: StoredTranslation[] = [];
  let cursor: string | null = null;
  do {
    const page = await ctx.sdk.data.list({
      table: TABLE,
      where: { entity_type: entityType, entity_id: entityId, locale: { in: chain } },
      limit: 200,
      cursor,
    });
    for (const item of page.items) {
      const row = item as Row;
      out.push({ locale: String(row.locale), field: String(row.field), content: String(row.content) });
    }
    cursor = page.next_cursor;
  } while (cursor !== null);
  return out;
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async putTranslation(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'the body must be an object');
    for (const key of Object.keys(body)) {
      if (!PUT_FIELDS.includes(key)) throw fail('bad_input', `unknown field ${key}`);
    }
    const entityType = readEntityType(body.entity_type);
    const entityId = readEntityId(body.entity_id);
    const locale = canonicalLocale(body.locale);
    if (locale === null) throw fail('bad_input', 'locale is not a valid language tag');
    const field = readField(body.field);
    const content = readContent(body.content);
    const stored = await ctx.sdk.data.insert_if_absent({
      table: TABLE,
      key: ['entity_type', 'entity_id', 'locale', 'field'],
      row: { entity_type: entityType, entity_id: entityId, locale, field, content },
    });
    if (!stored.inserted) {
      await ctx.sdk.data.update({
        table: TABLE,
        id: stored.row.id,
        patch: { content },
        expected_version: stored.row.version,
      });
    }
    return {
      status: stored.inserted ? 201 : 200,
      body: { id: stored.row.id, entity_type: entityType, entity_id: entityId, locale, field },
    };
  },

  async listTranslations(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const query = asRecord(request?.query) ?? {};
    const where: Record<string, string> = {};
    if (query.entity_type !== undefined) where.entity_type = readEntityType(query.entity_type);
    if (query.entity_id !== undefined) where.entity_id = readEntityId(query.entity_id);
    if (query.locale !== undefined) {
      const locale = canonicalLocale(query.locale);
      if (locale === null) throw fail('bad_input', 'locale is not a valid language tag');
      where.locale = locale;
    }
    const limit = query.limit === undefined ? 50 : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw fail('bad_input', 'limit must be an integer from 1 to 200');
    }
    const page = await ctx.sdk.data.list({
      table: TABLE,
      where,
      order_by: { column: 'id', direction: 'asc' },
      limit,
      cursor: typeof query.cursor === 'string' ? query.cursor : null,
    });
    return {
      status: 200,
      body: {
        items: page.items.map((item) => {
          const row = item as Row;
          return {
            id: row.id,
            entity_type: String(row.entity_type),
            entity_id: String(row.entity_id),
            locale: String(row.locale),
            field: String(row.field),
            content: String(row.content),
          };
        }),
        next_cursor: page.next_cursor,
      },
    };
  },

  async deleteTranslation(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const id = typeof params.id === 'string' ? params.id : '';
    if (id === '') throw fail('bad_input', 'id is required');
    await ctx.sdk.data.get({ table: TABLE, id });
    await ctx.sdk.data.delete({ table: TABLE, id });
    return { status: 200, body: { deleted: true } };
  },

  async getStoreTranslations(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const query = asRecord(request?.query) ?? {};
    const headers = Object.fromEntries(
      Object.entries(asRecord(request?.headers) ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
    );
    const entityType = readEntityType(params.entity_type);
    const entityId = readEntityId(params.entity_id);
    let requested: string | null;
    if (query.locale !== undefined) {
      requested = canonicalLocale(query.locale);
      if (requested === null) throw fail('bad_input', 'locale is not a valid language tag');
    } else {
      requested = preferredLocale(headers['accept-language']);
    }
    const chain = localeChain(requested, await storeDefault(ctx));
    const { fields, resolved_locales } = resolveFields(chain, await rowsFor(ctx, entityType, entityId, chain));
    // Vary tells shared caches the answer depends on the language header. The route declares no cache,
    // because the response cache key ignores headers.
    return {
      status: 200,
      headers: { vary: 'Accept-Language' },
      body: { entity_type: entityType, entity_id: entityId, locale: chain[0] ?? 'en', fields, resolved_locales },
    };
  },
};
