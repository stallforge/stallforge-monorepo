import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRegistry, type PageEntry } from '../src/pages/build-registry.ts';
import { CORE_ROUTES, mergeRoutes } from '../src/shell/routes.ts';

const page = (id: string, route: string, extra: Partial<PageEntry> = {}): { default: PageEntry } => ({
  default: { id, route, titleKey: `t.${id}`, load: async () => ({ default: null }), ...extra },
});

test('collects entries in file order and builds the route table', () => {
  const r = buildRegistry({
    './plugins/register.ts': page('plugins', '/platform/plugins', { permission: 'plugin:read' }),
    './jobs/register.ts': page('jobs', '/platform/jobs'),
  });
  assert.deepEqual(
    r.entries.map((e) => e.id),
    ['jobs', 'plugins'],
  );
  assert.deepEqual(
    r.table.find((t) => t.id === 'plugins'),
    { id: 'plugins', pattern: '/platform/plugins', titleKey: 't.plugins', permission: 'plugin:read' },
  );
});
test('rejects a duplicate id and names both files', () => {
  assert.throws(
    () => buildRegistry({ './a/register.ts': page('x', '/a'), './b/register.ts': page('x', '/b') }),
    /"x" is registered twice \(\.\/a\/register\.ts and \.\/b\/register\.ts\)/,
  );
});
test('rejects a duplicate route, also when only the parameter name differs', () => {
  assert.throws(
    () => buildRegistry({ './a/register.ts': page('a', '/p/:x'), './b/register.ts': page('b', '/p/:y') }),
    /Route "\/p\/:y" is registered twice/,
  );
});
test('rejects an entry that lacks a field or has a relative route', () => {
  assert.throws(
    () => buildRegistry({ './a/register.ts': { default: { id: 'a' } as unknown as PageEntry } }),
    /missing id, route, titleKey or load/,
  );
  assert.throws(() => buildRegistry({ './a/register.ts': page('a', 'a') }), /missing/);
});
test('has() answers for a concrete nav route against parameter patterns', () => {
  const r = buildRegistry({
    './a/register.ts': page('plugin', '/platform/plugins/:name'),
    './b/register.ts': page('plugins', '/platform/plugins'),
  });
  assert.equal(r.has('/platform/plugins'), true);
  assert.equal(r.has('/platform/plugins/orders'), true);
  assert.equal(r.has('/platform/jobs'), false);
});
test('an empty glob gives an empty registry', () => assert.deepEqual(buildRegistry({}).entries, []));

// merging with the core route table (routes.ts)
test('a registered page replaces the core entry with the same id and keeps the order of the rest', () => {
  const merged = mergeRoutes(CORE_ROUTES, [
    { id: 'core.jobs', pattern: '/platform/jobs', permission: 'job:read', titleKey: 'jobs.title' },
  ]);
  assert.equal(merged.length, CORE_ROUTES.length);
  assert.equal(merged.find((r) => r.id === 'core.jobs')!.titleKey, 'jobs.title');
  assert.deepEqual(
    merged.map((r) => r.id),
    CORE_ROUTES.map((r) => r.id),
  );
});
test('a registered page with a new id is added, and every core route has a unique pattern', () => {
  assert.equal(
    mergeRoutes(CORE_ROUTES, [{ id: 'orders.list', pattern: '/sell/orders', titleKey: 'x' }]).length,
    CORE_ROUTES.length + 1,
  );
  assert.equal(new Set(CORE_ROUTES.map((r) => r.pattern)).size, CORE_ROUTES.length);
});
