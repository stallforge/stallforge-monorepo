import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = 'translations';

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

async function withHost(run: (host: Host) => Promise<void>): Promise<void> {
  const host = await createTestkitAdapter().create();
  try {
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

const route = (
  host: Host,
  method: string,
  pathName: string,
  body: unknown = null,
  query: Record<string, unknown> = {},
  headers: Record<string, unknown> = {},
  params: Record<string, unknown> = {},
) => host.callRoute(PLUGIN, { method, path: pathName, params, query, headers, body });

test('manifest declares no reserved columns, exact policies, public_fields and no cache on the store route', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')) as {
    tables: Array<{ columns: Array<{ name: string }> }>;
    routes: Array<{
      path: string;
      policy: string;
      public_fields?: string;
      cache?: unknown;
    }>;
    policies: Array<{ resource: string; operations: string[] }>;
  };
  const reserved = new Set(['id', 'version', 'created_at', 'updated_at', 'store_id', 'tenant_id']);
  for (const table of manifest.tables) {
    for (const column of table.columns) {
      assert.equal(reserved.has(column.name), false, column.name);
    }
  }
  for (const routeDecl of manifest.routes) {
    assert.ok(
      routeDecl.policy === 'publishable' ||
        routeDecl.policy === 'translations:read' ||
        routeDecl.policy === 'translations:write',
      routeDecl.policy,
    );
  }
  const store = manifest.routes.find((item) => item.path === '/store/translations/:entity_type/:entity_id');
  assert.ok(store);
  assert.equal(store.public_fields, 'public-fields.json');
  assert.equal('cache' in store, false);
  const allow = JSON.parse(fs.readFileSync(path.join(dir, 'public-fields.json'), 'utf8')) as { allow: string[] };
  assert.deepEqual(allow.allow, ['entity_type', 'entity_id', 'locale', 'fields', 'resolved_locales']);
});

test('put stores a canonical locale and updates the same row on a second write', async () => {
  await withHost(async (host) => {
    const created = await route(host, 'PUT', '/translations', {
      entity_type: 'product',
      entity_id: 'prod-a',
      locale: 'pt-br',
      field: 'title',
      content: 'Titulo',
    });
    assert.equal(created.status, 201);
    const createdBody = created.body as { id: string; locale: string };
    assert.equal(createdBody.locale, 'pt-BR');

    const updated = await route(host, 'PUT', '/translations', {
      entity_type: 'product',
      entity_id: 'prod-a',
      locale: 'pt-BR',
      field: 'title',
      content: 'Titulo 2',
    });
    assert.equal(updated.status, 200);
    assert.equal((updated.body as { id: string }).id, createdBody.id);
  });
});

test('put refuses bad entity, locale, field, content and unknown keys', async () => {
  await withHost(async (host) => {
    const cases: Array<Record<string, unknown>> = [
      { entity_type: 'Product', entity_id: 'prod-a', locale: 'en', field: 'title', content: 'x' },
      { entity_type: 'product', entity_id: '', locale: 'en', field: 'title', content: 'x' },
      { entity_type: 'product', entity_id: 'prod-a', locale: 'english', field: 'title', content: 'x' },
      { entity_type: 'product', entity_id: 'prod-a', locale: 'en', field: 'Title', content: 'x' },
      { entity_type: 'product', entity_id: 'prod-a', locale: 'en', field: 'title', content: '' },
      { entity_type: 'product', entity_id: 'prod-a', locale: 'en', field: 'title', content: 'x'.repeat(20001) },
      { entity_type: 'product', entity_id: 'prod-a', locale: 'en', field: 'title', content: 1 },
      { entity_type: 'product', entity_id: 'prod-a', locale: 'en', field: 'title', content: 'x', extra: true },
    ];
    for (const body of cases) {
      const answer = await route(host, 'PUT', '/translations', body);
      assert.equal(answer.status, 400, JSON.stringify(body));
      assert.equal((answer.body as { error: { code: string } }).error.code, 'bad_input');
    }
  });
});

test('list filters and paginates; delete removes a row and a second delete is not_found', async () => {
  await withHost(async (host) => {
    const first = await route(host, 'PUT', '/translations', {
      entity_type: 'product',
      entity_id: 'prod-a',
      locale: 'en',
      field: 'title',
      content: 'One',
    });
    await route(host, 'PUT', '/translations', {
      entity_type: 'product',
      entity_id: 'prod-a',
      locale: 'fr',
      field: 'title',
      content: 'Un',
    });
    await route(host, 'PUT', '/translations', {
      entity_type: 'product',
      entity_id: 'prod-b',
      locale: 'en',
      field: 'title',
      content: 'Two',
    });

    const listed = await route(host, 'GET', '/translations', null, {
      entity_type: 'product',
      entity_id: 'prod-a',
      locale: 'en',
    });
    assert.equal(listed.status, 200);
    const items = (listed.body as { items: Array<{ locale: string; content: string }> }).items;
    assert.equal(items.length, 1);
    assert.equal(items[0]?.content, 'One');

    const id = (first.body as { id: string }).id;
    const deleted = await route(host, 'DELETE', `/translations/${id}`, null, {}, {}, { id });
    assert.equal(deleted.status, 200);
    assert.equal((deleted.body as { deleted: boolean }).deleted, true);

    const again = await route(host, 'DELETE', `/translations/${id}`, null, {}, {}, { id });
    assert.equal(again.status, 404);
    assert.equal((again.body as { error: { code: string } }).error.code, 'not_found');
  });
});

test('store route resolves per field, carries vary Accept-Language, and works for empty entities', async () => {
  await withHost(async (host) => {
    await route(host, 'PUT', '/translations', {
      entity_type: 'product',
      entity_id: 'prod-a',
      locale: 'fr',
      field: 'title',
      content: 'Bonjour',
    });
    await route(host, 'PUT', '/translations', {
      entity_type: 'product',
      entity_id: 'prod-a',
      locale: 'en',
      field: 'description',
      content: 'Hello desc',
    });

    const answer = await route(
      host,
      'GET',
      '/store/translations/product/prod-a',
      null,
      { locale: 'fr' },
      {},
      { entity_type: 'product', entity_id: 'prod-a' },
    );
    assert.equal(answer.status, 200);
    assert.equal(answer.headers?.vary, 'Accept-Language');
    const body = answer.body as {
      locale: string;
      fields: Record<string, string>;
      resolved_locales: Record<string, string>;
    };
    assert.equal(body.locale, 'fr');
    assert.deepEqual(body.fields, { description: 'Hello desc', title: 'Bonjour' });
    assert.deepEqual(body.resolved_locales, { description: 'en', title: 'fr' });

    const empty = await route(
      host,
      'GET',
      '/store/translations/product/missing',
      null,
      { locale: 'en' },
      {},
      { entity_type: 'product', entity_id: 'missing' },
    );
    assert.equal(empty.status, 200);
    assert.equal(empty.headers?.vary, 'Accept-Language');
    assert.deepEqual((empty.body as { fields: Record<string, string> }).fields, {});
  });
});

test('default_locale setting is used after the requested locale and its language', async () => {
  await withHost(async (host) => {
    host.setSetting(PLUGIN, 'default_locale', 'de');
    await route(host, 'PUT', '/translations', {
      entity_type: 'product',
      entity_id: 'prod-a',
      locale: 'de',
      field: 'title',
      content: 'Hallo',
    });
    await route(host, 'PUT', '/translations', {
      entity_type: 'product',
      entity_id: 'prod-a',
      locale: 'en',
      field: 'title',
      content: 'Hello',
    });

    const answer = await route(
      host,
      'GET',
      '/store/translations/product/prod-a',
      null,
      { locale: 'fr' },
      {},
      { entity_type: 'product', entity_id: 'prod-a' },
    );
    const body = answer.body as { fields: Record<string, string>; resolved_locales: Record<string, string> };
    assert.equal(body.fields.title, 'Hallo');
    assert.equal(body.resolved_locales.title, 'de');
  });
});

test('query locale wins over accept-language; invalid query is bad_input; invalid header is ignored', async () => {
  await withHost(async (host) => {
    await route(host, 'PUT', '/translations', {
      entity_type: 'product',
      entity_id: 'prod-a',
      locale: 'de',
      field: 'title',
      content: 'Hallo',
    });
    await route(host, 'PUT', '/translations', {
      entity_type: 'product',
      entity_id: 'prod-a',
      locale: 'fr',
      field: 'title',
      content: 'Bonjour',
    });

    const withQuery = await route(
      host,
      'GET',
      '/store/translations/product/prod-a',
      null,
      { locale: 'fr' },
      { 'accept-language': 'de' },
      { entity_type: 'product', entity_id: 'prod-a' },
    );
    assert.equal((withQuery.body as { fields: { title: string } }).fields.title, 'Bonjour');

    const badQuery = await route(
      host,
      'GET',
      '/store/translations/product/prod-a',
      null,
      { locale: 'not-a-locale!!!!' },
      {},
      { entity_type: 'product', entity_id: 'prod-a' },
    );
    assert.equal(badQuery.status, 400);
    assert.equal((badQuery.body as { error: { code: string } }).error.code, 'bad_input');

    const fromHeader = await route(
      host,
      'GET',
      '/store/translations/product/prod-a',
      null,
      {},
      { 'accept-language': 'de-CH;q=0.9, fr;q=0.5' },
      { entity_type: 'product', entity_id: 'prod-a' },
    );
    assert.equal((fromHeader.body as { fields: { title: string } }).fields.title, 'Hallo');

    const badHeader = await route(
      host,
      'GET',
      '/store/translations/product/prod-a',
      null,
      {},
      { 'accept-language': 'not-valid!!!!' },
      { entity_type: 'product', entity_id: 'prod-a' },
    );
    assert.equal(badHeader.status, 200);
    assert.equal((badHeader.body as { locale: string }).locale, 'en');
  });
});
