import assert from 'node:assert/strict';
import test from 'node:test';
import { buildNav, firstAllowed, type NavAnswer } from '../src/shell/nav-model.ts';

const item = (id: string, group: string, order: number, route: string, extra = {}) => ({
  id,
  plugin: null,
  kind: 'core',
  title_key: `nav.${id}`,
  icon: 'x',
  order,
  route,
  permission: 'p',
  ...extra,
});
const answer: NavAnswer = {
  version: 1,
  groups: [
    {
      id: 'platform',
      items: [
        item('core.jobs', 'platform', 400, '/platform/jobs'),
        item('core.plugins', 'platform', 100, '/platform/plugins'),
      ],
    },
    { id: 'home', items: [item('core.home', 'home', 0, '/')] },
    { id: 'sell', items: [] },
  ],
};
const all = () => true;

test('groups come in the fixed order whatever order the server sends', () =>
  assert.deepEqual(
    buildNav(answer, all).map((g) => g.id),
    ['home', 'platform'],
  ));
test('entries sort by order then id', () =>
  assert.deepEqual(
    buildNav(answer, all)[1]!.items.map((i) => i.id),
    ['core.plugins', 'core.jobs'],
  ));
test('a group with no entries is not drawn', () => assert.ok(!buildNav(answer, all).some((g) => g.id === 'sell')));
test('an entry with no page stays visible and disabled', () => {
  const groups = buildNav(answer, (route) => route !== '/platform/jobs');
  const jobs = groups[1]!.items.find((i) => i.id === 'core.jobs')!;
  assert.equal(jobs.available, false);
  assert.equal(groups[1]!.items.find((i) => i.id === 'core.plugins')!.available, true);
});
test('a withheld entry never appears (the model adds nothing the server did not send)', () => {
  const ids = buildNav(
    { version: 1, groups: [{ id: 'platform', items: [item('core.plugins', 'platform', 100, '/platform/plugins')] }] },
    all,
  ).flatMap((g) => g.items.map((i) => i.id));
  assert.deepEqual(ids, ['core.plugins']);
});
test('malformed entries and unknown groups are dropped, not thrown on', () => {
  const groups = buildNav(
    {
      version: 1,
      groups: [
        {
          id: 'platform',
          items: [
            null,
            'x',
            { id: 'a' },
            item('ok', 'platform', 1, '/platform/ok'),
            item('rel', 'platform', 2, 'platform/rel'),
          ],
        },
        { id: 'zzz', items: [item('q', 'zzz', 1, '/q')] },
      ],
    },
    all,
  );
  assert.deepEqual(
    groups.map((g) => g.id),
    ['platform'],
  );
  assert.deepEqual(
    groups[0]!.items.map((i) => i.id),
    ['ok'],
  );
});
test('firstAllowed skips disabled entries', () => {
  const groups = buildNav(answer, (route) => route === '/platform/plugins');
  assert.equal(firstAllowed(groups)?.id, 'core.plugins');
  assert.equal(firstAllowed(buildNav(answer, () => false)), null);
});
test('a plugin entry keeps its plugin name for the sidebar', () => {
  const groups = buildNav(
    {
      version: 1,
      groups: [
        {
          id: 'sell',
          items: [item('orders/list', 'sell', 100, '/sell/orders/list', { plugin: 'orders', kind: 'screen' })],
        },
      ],
    },
    all,
  );
  assert.equal(groups[0]!.items[0]!.plugin, 'orders');
});
