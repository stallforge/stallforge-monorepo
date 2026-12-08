import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildHref,
  createRouter,
  matchRoute,
  normalizeBase,
  parseQuery,
  type RouteDef,
  resolve,
  stripBase,
  type WindowLike,
} from '../src/shell/router.ts';

const TABLE: RouteDef[] = [
  { id: 'home', pattern: '/', titleKey: 't.home' },
  { id: 'plugins', pattern: '/platform/plugins', permission: 'plugin:read', titleKey: 't.plugins' },
  { id: 'plugin', pattern: '/platform/plugins/:name', permission: 'plugin:read', titleKey: 't.plugin' },
  { id: 'plugin-new', pattern: '/platform/plugins/new', permission: 'plugin:install', titleKey: 't.new' },
  { id: 'user', pattern: '/platform/users/:id/roles/:role', titleKey: 't.user' },
];

// matching (6)
test('matches the root', () => assert.equal(matchRoute(TABLE, '/')?.id, 'home'));
test('matches a static path and ignores one trailing slash', () => {
  assert.equal(matchRoute(TABLE, '/platform/plugins')?.id, 'plugins');
  assert.equal(matchRoute(TABLE, '/platform/plugins/')?.id, 'plugins');
});
test('matches a parameter and decodes it once', () => {
  assert.deepEqual({ ...matchRoute(TABLE, '/platform/plugins/a%2520b')!.params }, { name: 'a%20b' });
  assert.deepEqual({ ...matchRoute(TABLE, '/platform/plugins/caf%C3%A9')!.params }, { name: 'café' });
});
test('a static route wins over a parameter route', () =>
  assert.equal(matchRoute(TABLE, '/platform/plugins/new')?.id, 'plugin-new'));
test('two parameters in one path', () =>
  assert.deepEqual({ ...matchRoute(TABLE, '/platform/users/7/roles/admin')!.params }, { id: '7', role: 'admin' }));
test('a query string and a hash do not change the match', () => {
  const m = matchRoute(TABLE, '/platform/plugins?x=1&x=2&y=3#top')!;
  assert.equal(m.id, 'plugins');
  assert.deepEqual({ ...m.query }, { x: ['1', '2'], y: '3' });
});
// rejection (4)
test('rejects parent and current segments', () => {
  for (const p of ['/platform/plugins/..', '/platform/plugins/%2e%2e', '/platform/plugins/.', '/platform/../plugins'])
    assert.equal(matchRoute(TABLE, p), null, p);
});
test('rejects an encoded slash or backslash', () => {
  for (const p of ['/platform/plugins/a%2Fb', '/platform/plugins/a%2fb', '/platform/plugins/a%5Cb'])
    assert.equal(matchRoute(TABLE, p), null, p);
});
test('rejects empty segments and malformed escapes', () => {
  for (const p of [
    '/platform//plugins',
    '//platform/plugins',
    '/platform/plugins//',
    '/platform/plugins/%E0%A4%A',
    'platform/plugins',
  ])
    assert.equal(matchRoute(TABLE, p), null, p);
});
test('query keeps repeated keys as arrays, caps at 50 pairs and cannot pollute', () => {
  const many = Array.from({ length: 80 }, (_, i) => `k${i}=${i}`).join('&');
  assert.equal(Object.keys(parseQuery(many)).length, 50);
  const q = parseQuery('__proto__=x&constructor=y&a=%E0');
  assert.equal(({} as Record<string, unknown>).x, undefined);
  assert.equal(Object.getPrototypeOf(q), null);
  assert.equal('a' in q, false);
});
// base path (3)
test('base is normalized to one form', () => {
  assert.equal(normalizeBase('/admin/'), '/admin');
  assert.equal(normalizeBase('admin'), '/admin');
  assert.equal(normalizeBase(undefined), '/admin');
  assert.equal(normalizeBase('/'), '');
  assert.equal(normalizeBase('/a/../b/'), '/a/b');
});
test('stripBase removes the prefix only on a segment boundary', () => {
  assert.equal(stripBase('/admin', '/admin/platform/plugins'), '/platform/plugins');
  assert.equal(stripBase('/admin', '/admin'), '/');
  assert.equal(stripBase('/admin', '/administrator'), null);
  assert.equal(stripBase('', '/x'), '/x');
});
test('links include the base for a default and a custom prefix', () => {
  assert.equal(buildHref('/admin', TABLE, 'plugin', { name: 'a b' }), '/admin/platform/plugins/a%20b');
  assert.equal(
    buildHref('/ops/console', TABLE, 'plugins', {}, { q: ['a', 'b'] }),
    '/ops/console/platform/plugins?q=a&q=b',
  );
  assert.equal(buildHref('/admin', TABLE, 'home'), '/admin/');
  assert.equal(buildHref('', TABLE, 'home'), '/');
  assert.throws(() => buildHref('/admin', TABLE, 'plugin'), /Missing route parameter/);
});
// permission (2)
test('a route that needs a permission the member lacks is forbidden', () => {
  const r = resolve(TABLE, () => false, '/platform/plugins');
  assert.equal(r.kind, 'forbidden');
  assert.equal(r.kind === 'forbidden' && r.permission, 'plugin:read');
});
test('unknown paths are not-found and open routes need no permission', () => {
  assert.equal(resolve(TABLE, () => false, '/nope').kind, 'not-found');
  assert.equal(resolve(TABLE, () => false, '/').kind, 'page');
});

function fakeWindow(path: string) {
  const listeners = new Map<string, Set<(e: { preventDefault(): void; returnValue?: string }) => void>>();
  const pushed: string[] = [];
  const win: WindowLike = {
    location: { pathname: path, search: '' },
    history: {
      pushState: (_s, _t, url) => {
        pushed.push(url);
        const [p, q = ''] = url.split('?');
        win.location.pathname = p!;
        win.location.search = q ? `?${q}` : '';
      },
      replaceState: (_s, _t, url) => {
        const [p, q = ''] = url.split('?');
        win.location.pathname = p!;
        win.location.search = q ? `?${q}` : '';
      },
    },
    addEventListener: (type, l) => {
      (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(l);
    },
    removeEventListener: (type, l) => {
      listeners.get(type)?.delete(l);
    },
  };
  return {
    win,
    pushed,
    count: (type: string) => listeners.get(type)?.size ?? 0,
    fire: (type: string) => {
      const e = {
        preventDefault() {
          this.prevented = true;
        },
        prevented: false,
      } as { preventDefault(): void; returnValue?: string; prevented: boolean };
      for (const l of listeners.get(type) ?? []) l(e);
      return e;
    },
  };
}
// dirty guard (3)
test('a clean page navigates without asking', async () => {
  const w = fakeWindow('/admin/');
  let asked = 0;
  const router = createRouter({
    win: w.win,
    base: '/admin',
    table: TABLE,
    can: () => true,
    confirmLeave: async () => {
      asked += 1;
      return true;
    },
  });
  assert.equal(await router.navigate('/admin/platform/plugins'), true);
  assert.equal(asked, 0);
  assert.equal(router.current.kind, 'page');
});
test('a dirty page asks, and a no keeps the page and the address', async () => {
  const w = fakeWindow('/admin/');
  const router = createRouter({
    win: w.win,
    base: '/admin',
    table: TABLE,
    can: () => true,
    confirmLeave: async () => false,
  });
  router.setDirty(() => true);
  assert.equal(await router.navigate('/admin/platform/plugins'), false);
  assert.deepEqual(w.pushed, []);
  router.setDirty(() => false);
  assert.equal(await router.navigate('/admin/platform/plugins'), true);
});
test('beforeunload is listened to only while a page is registered as dirty', () => {
  const w = fakeWindow('/admin/');
  const router = createRouter({
    win: w.win,
    base: '/admin',
    table: TABLE,
    can: () => true,
    confirmLeave: async () => true,
  });
  assert.equal(w.count('beforeunload'), 0);
  router.setDirty(() => true);
  router.setDirty(() => true);
  assert.equal(w.count('beforeunload'), 1);
  assert.equal(w.fire('beforeunload').prevented, true);
  router.setDirty(() => false); // still registered but clean
  assert.equal(w.fire('beforeunload').prevented, false);
  router.setDirty(null);
  assert.equal(w.count('beforeunload'), 0);
});
test('a path outside the base is not-found', () => {
  const w = fakeWindow('/elsewhere');
  const router = createRouter({
    win: w.win,
    base: '/admin',
    table: TABLE,
    can: () => true,
    confirmLeave: async () => true,
  });
  assert.equal(router.current.kind, 'not-found');
});
test('to() builds the address from the base and path reads it back', async () => {
  const w = fakeWindow('/ops/console/');
  const router = createRouter({
    win: w.win,
    base: '/ops/console',
    table: TABLE,
    can: () => true,
    confirmLeave: async () => true,
  });
  await router.to('/platform/plugins');
  assert.deepEqual(w.pushed, ['/ops/console/platform/plugins']);
  assert.equal(router.path, '/platform/plugins');
  assert.equal(router.base, '/ops/console');
  assert.equal(router.current.kind, 'page');
});
