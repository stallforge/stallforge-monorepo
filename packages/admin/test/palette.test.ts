import assert from 'node:assert/strict';
import test from 'node:test';
import { buildNav } from '../src/shell/nav-model.ts';
import {
  type Candidate,
  createRecents,
  MAX_RECENTS,
  MAX_RESULTS,
  move,
  pageCandidates,
  RECENTS_KEY,
  search,
} from '../src/shell/palette.ts';

const page = (id: string, label: string): Candidate => ({ id, kind: 'page', label, route: `/${id}` });
const C = [
  page('plugins', 'Plugins'),
  page('users', 'Users and roles'),
  page('settings', 'Settings'),
  page('jobs', 'Jobs'),
  page('audit', 'Audit log'),
  page('health', 'Health'),
  page('branding', 'Branding'),
  page('screens', 'Screens'),
  page('home', 'Home'),
];
const ids = (q: string, recents: string[] = [], candidates = C) =>
  search({ query: q, candidates, recents }).map((r) => r.id);

test('an exact prefix beats a word prefix beats a subsequence', () => {
  const list = [page('a', 'Audit log'), page('b', 'Plugin audit'), page('c', 'Apple user data')];
  assert.deepEqual(ids('au', [], list), ['a', 'b', 'c']);
});
test('matching ignores case and accents', () => {
  assert.deepEqual(ids('CAFE', [], [page('c', 'Café menu')]), ['c']);
  assert.deepEqual(ids('plug'), ['plugins']);
});
test('a word prefix matches inside a label', () => assert.deepEqual(ids('roles'), ['users']));
test('a subsequence matches letters in order and rejects other orders', () => {
  assert.deepEqual(ids('stg'), ['settings']);
  assert.deepEqual(ids('gts'), []);
});
test('ties go to the more recent page, then alphabetical', () => {
  const list = [page('b', 'Beta one'), page('a', 'Beta two'), page('c', 'Beta three')];
  assert.deepEqual(ids('beta', [], list), ['b', 'c', 'a']); // Beta one, Beta three, Beta two
  assert.deepEqual(ids('beta', ['c', 'a'], list), ['c', 'a', 'b']);
});
test('numbers sort naturally in the tie-break', () =>
  assert.deepEqual(ids('step', [], [page('x', 'Step 10'), page('y', 'Step 2')]), ['y', 'x']));
test('at most eight results', () => {
  const many = Array.from({ length: 30 }, (_, i) => page(`p${i}`, `Page ${i}`));
  assert.equal(search({ query: 'page', candidates: many, recents: [] }).length, MAX_RESULTS);
});
test('an empty query shows recents first, then the rest in the given order', () => {
  const r = search({ query: '', candidates: C, recents: ['jobs', 'audit'] });
  assert.deepEqual(
    r.slice(0, 3).map((x) => x.id),
    ['jobs', 'audit', 'plugins'],
  );
  assert.deepEqual(
    r.slice(0, 3).map((x) => x.recent),
    [true, true, false],
  );
  assert.equal(r.length, MAX_RESULTS);
});
test('a recent page that is no longer a candidate is dropped', () =>
  assert.deepEqual(ids('', ['gone', 'jobs']).slice(0, 2), ['jobs', 'plugins']));
test('recents keep five, newest first, without duplicates', () => {
  const store = new Map<string, string>();
  const recents = createRecents({ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) });
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'c']) recents.push(id);
  assert.deepEqual(recents.list(), ['c', 'f', 'e', 'd', 'b']);
  assert.equal(recents.list().length, MAX_RECENTS);
});
test('bad stored recents are ignored', () => {
  for (const bad of ['{', '"x"', '[1,2]', 'null'])
    assert.deepEqual(createRecents({ getItem: () => bad, setItem() {} }).list(), [], bad);
  assert.deepEqual(createRecents({ getItem: () => '[1,"a"]', setItem() {} }).list(), ['a']);
  assert.equal(RECENTS_KEY.includes('token'), false);
});
test('only entries the member can open and this admin has a page for become candidates', () => {
  const nav = buildNav(
    {
      version: 1,
      groups: [
        {
          id: 'platform',
          items: [
            {
              id: 'core.jobs',
              plugin: null,
              kind: 'core',
              title_key: 'nav.jobs',
              icon: 'x',
              order: 1,
              route: '/platform/jobs',
              permission: 'job:read',
            },
            {
              id: 'core.audit',
              plugin: null,
              kind: 'core',
              title_key: 'nav.audit',
              icon: 'x',
              order: 2,
              route: '/platform/audit',
              permission: 'audit:read',
            },
          ],
        },
      ],
    },
    (route) => route === '/platform/jobs',
  );
  assert.deepEqual(
    pageCandidates(nav, (k) => k).map((c) => c.id),
    ['core.jobs'],
  );
});
test('actions are searched with pages and carry no route', () => {
  const list = [...C, { id: 'action.sign-out', kind: 'action' as const, label: 'Sign out' }];
  const r = search({ query: 'sign', candidates: list, recents: [] });
  assert.equal(r[0]!.id, 'action.sign-out');
  assert.equal(r[0]!.route, undefined);
});
test('arrow keys wrap at both ends and an empty list has no selection', () => {
  assert.equal(move(0, -1, 5), 4);
  assert.equal(move(4, 1, 5), 0);
  assert.equal(move(2, 1, 5), 3);
  assert.equal(move(-1, 1, 0), -1);
});
test('the module makes no network call', async () => {
  const source = await import('node:fs').then((fs) =>
    fs.readFileSync(new URL('../src/shell/palette.ts', import.meta.url), 'utf8'),
  );
  assert.equal(/\bfetch\s*\(|XMLHttpRequest|WebSocket/.test(source), false);
});
