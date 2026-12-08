// The guide and the route registry must agree both ways: no admin route without a mention, no mention without a route.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listSourceFiles } from '../../tools/lib/route-scan.mjs';
import { documentedRoutes, routeKey } from '../support/guide-blocks.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const runtimeRoot = join(here, '../..');
const GUIDE = join(runtimeRoot, 'docs/admin-integration.md');
const MAX_UNDOCUMENTED = 8;
// Routes the admin calls that live outside the admin API folder. VERIFY: file names from the earlier route plans.
const EXTRA_FILES = ['src/http/core.routes.mjs', 'src/http/settings.routes.mjs', 'src/auth/auth.routes.mjs'];

/** A guide path with a literal segment (`core`) matches a registered parameter segment (`:x`), and the other way round. */
export function sameRoute(documentedKey, registeredKey) {
  const [dm, dp] = documentedKey.split(' ');
  const [rm, rp] = registeredKey.split(' ');
  if (dm !== rm) return false;
  const d = dp.split('/');
  const r = rp.split('/');
  return d.length === r.length && r.every((part, i) => part === ':x' || d[i] === ':x' || part === d[i]);
}

/** Pure: the problems between the registered routes, the documented ones and the allow-list. */
export function coverageProblems({ registered, documented, allowed }) {
  const problems = [];
  if (allowed.length > MAX_UNDOCUMENTED)
    problems.push(`the allow-list has ${allowed.length} entries; the limit is ${MAX_UNDOCUMENTED}`);
  for (const entry of allowed) {
    if (!/^[A-Z]+ \//.test(String(entry.route)) || typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      problems.push(`allow-list entry ${JSON.stringify(entry)} needs a route and a non-empty reason`);
    } else if (![...registered.keys()].some((r) => sameRoute(routeKey(entry.route), r)))
      problems.push(`allow-list entry ${entry.route} is not a registered route`);
  }
  const excused = new Set(allowed.filter((e) => /^[A-Z]+ \//.test(String(e.route))).map((e) => routeKey(e.route)));
  for (const [key, id] of registered) {
    if (![...documented].some((d) => sameRoute(d, key)) && ![...excused].some((e) => sameRoute(e, key)))
      problems.push(`${id} is registered and not in the guide`);
  }
  for (const key of documented)
    if (![...registered.keys()].some((r) => sameRoute(key, r)))
      problems.push(`${key} is in the guide and is not a registered route`);
  return problems;
}

/** Every route of the admin API folder plus the listed core files, keyed in the guide's normal form. */
export async function registeredAdminRoutes(root = runtimeRoot) {
  const files = [
    ...listSourceFiles(root, 'src/admin-api').filter((f) => f.endsWith('.routes.mjs')),
    ...EXTRA_FILES.filter((f) => existsSync(join(root, f))),
  ];
  const registered = new Map();
  for (const file of files) {
    const mod = await import(pathToFileURL(join(root, file)).href);
    // VERIFY: admin API modules export `routes` or `createRoutes(get)`; the route check accepts only an array today.
    const routes = Array.isArray(mod.routes) ? mod.routes : (mod.createRoutes?.(() => ({})) ?? []);
    for (const route of routes)
      if (route.id.split(' ')[1].startsWith('/api/')) registered.set(routeKey(route.id), route.id);
  }
  return registered;
}

test('the checker names an undocumented route, a documented route that does not exist, a stale allow-list entry and a missing reason', () => {
  const registered = new Map([
    ['GET /api/a', 'GET /api/a'],
    ['GET /api/b/:x', 'GET /api/b/:id'],
    ['POST /api/c', 'POST /api/c'],
  ]);
  const documented = new Set(['GET /api/a', 'GET /api/ghost']);
  const problems = coverageProblems({
    registered,
    documented,
    allowed: [
      { route: 'POST /api/c', reason: 'internal use' },
      { route: 'GET /api/old', reason: 'x' },
      { route: 'GET /api/b/:id', reason: ' ' },
    ],
  });
  assert.deepEqual(
    problems.sort(),
    [
      'GET /api/ghost is in the guide and is not a registered route',
      'allow-list entry GET /api/old is not a registered route',
      'allow-list entry {"route":"GET /api/b/:id","reason":" "} needs a route and a non-empty reason',
    ].sort(),
  );
  registered.set('DELETE /api/d', 'DELETE /api/d');
  assert.ok(
    coverageProblems({ registered, documented, allowed: [] }).includes(
      'DELETE /api/d is registered and not in the guide',
    ),
  );
  assert.equal(
    coverageProblems({
      registered: new Map(),
      documented: new Set(),
      allowed: Array.from({ length: 9 }, () => ({ route: 'GET /api/x', reason: 'y' })),
    })[0],
    'the allow-list has 9 entries; the limit is 8',
  );
});

test('every admin route is documented or excused, and every documented route exists [HEAD=absent; EXPECT<=8 excused]', async () => {
  const allowFile = JSON.parse(readFileSync(join(here, 'docs-undocumented.json'), 'utf8'));
  const documented = documentedRoutes(readFileSync(GUIDE, 'utf8'));
  const registered = await registeredAdminRoutes();
  assert.ok(registered.size > 0, 'the route loader found no admin routes');
  assert.deepEqual(coverageProblems({ registered, documented, allowed: allowFile.entries }), []);
});

test('every relative link in the guide points at a file', () => {
  const text = readFileSync(GUIDE, 'utf8');
  for (const match of text.matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)(?:#[^)]*)?\)/g)) {
    assert.ok(existsSync(join(dirname(GUIDE), match[1])), `the guide links to ${match[1]}, which does not exist`);
  }
});

test('the guide follows the prose rules: no em dash, no requirement or plan ids', () => {
  const text = readFileSync(GUIDE, 'utf8');
  assert.equal((text.match(new RegExp(String.fromCharCode(0x2014), 'g')) ?? []).length, 0);
  assert.equal((text.match(/\b[A-Z]{2,5}-\d{2}\b|\bD-\d{1,3}\b/g) ?? []).length, 0);
});
