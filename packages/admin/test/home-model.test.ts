import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checklist,
  columnsFor,
  needsAttention,
  pageState,
  placeWidgets,
  showWelcome,
  type Widget,
} from '../src/pages/home/model.ts';

const w = (id: string, order: number, extra: Partial<Widget> = {}): Widget => ({
  id,
  plugin: 'orders',
  kind: 'screen',
  title_key: `t.${id}`,
  order,
  permission: null,
  ...extra,
});
const title = (key: string) => key.replace('t.', '');
const all = new Set<string>();

test('widgets are ordered by the server order and then by title', () => {
  const out = placeWidgets([w('b', 100), w('a', 100), w('c', 50)], all, title, 3);
  assert.deepEqual(
    out.map((p) => p.widget.id),
    ['c', 'a', 'b'],
  );
});
test('a widget the member may not read is never placed', () => {
  const out = placeWidgets([w('a', 1, { permission: 'orders:read' }), w('b', 2)], new Set(['catalog:read']), title, 3);
  assert.deepEqual(
    out.map((p) => p.widget.id),
    ['b'],
  );
});
test('sizes become spans that never exceed the column count', () => {
  const widgets = [w('s', 1, { size: 'small' }), w('m', 2), w('l', 3, { size: 'wide' })];
  assert.deepEqual(
    placeWidgets(widgets, all, title, 3).map((p) => p.span),
    [1, 2, 3],
  );
  assert.deepEqual(
    placeWidgets(widgets, all, title, 1).map((p) => p.span),
    [1, 1, 1],
  );
});
test('the column count follows the container width between one and three', () => {
  assert.deepEqual(
    [320, 700, 900, 1400, 2400].map((px) => columnsFor(px)),
    [1, 2, 2, 3, 3],
  );
});
test('the order does not change with the column count', () => {
  const widgets = [w('a', 3), w('b', 1), w('c', 2)];
  const ids = (n: number) => placeWidgets(widgets, all, title, n).map((p) => p.widget.id);
  assert.deepEqual(ids(1), ids(3));
});
test('the checklist counts done steps and names the next one', () => {
  const steps = [
    { id: 'a', title_key: 'a', done: true },
    { id: 'b', title_key: 'b', done: false },
  ];
  assert.deepEqual(checklist(steps), { done: 1, total: 2, allDone: false, next: steps[1] });
  assert.equal(checklist(steps.map((s) => ({ ...s, done: true }))).allDone, true);
  assert.equal(checklist([]).allDone, false);
});
test('attention items need both a count and the permission to open the target', () => {
  const input = { failedChecks: 2, emptyRequiredSettings: 1 };
  assert.deepEqual(
    needsAttention(input, new Set(['system:read'])).map((a) => a.id),
    ['doctor'],
  );
  assert.deepEqual(
    needsAttention(input, new Set(['system:read', 'setting:read'])).map((a) => a.id),
    ['doctor', 'settings'],
  );
  assert.deepEqual(
    needsAttention({ failedChecks: 0, emptyRequiredSettings: null }, new Set(['system:read', 'setting:read'])),
    [],
  );
});
test('welcome shows only for an empty catalog the member can open', () => {
  assert.equal(showWelcome(0, new Set(['catalog:read'])), true);
  assert.equal(showWelcome(0, all), false);
  assert.equal(showWelcome(3, new Set(['catalog:read'])), false);
  assert.equal(showWelcome(null, new Set(['catalog:read'])), false);
});
test('one failing widget raises the banner count and does not blank the page', () => {
  const placed = placeWidgets([w('a', 1), w('b', 2)], all, title, 2);
  assert.deepEqual(pageState(placed, { a: { status: 'error' }, b: { status: 'ready' } }), {
    failed: 1,
    nothing: false,
  });
});
test('no placed widget at all gives the empty page state', () => {
  assert.deepEqual(pageState([], {}), { failed: 0, nothing: true });
});
