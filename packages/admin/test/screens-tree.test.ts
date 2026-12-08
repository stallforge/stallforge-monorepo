import assert from 'node:assert/strict';
import test from 'node:test';
import { names, normalize, resolveText, UNSUPPORTED } from '../src/screens/tree.ts';

const ALLOWED = new Set([
  'Page',
  'Section',
  'Stack',
  'Columns',
  'Tabs',
  'Divider',
  'Heading',
  'Text',
  'Badge',
  'Banner',
  'Link',
  'Image',
  'Icon',
  'Money',
  'DateTime',
  'Number',
  'KeyValueList',
  'EmptyState',
  'DataTable',
  'RecordView',
  'List',
  'Form',
  'ActionButton',
  'ActionMenu',
]);

const page = (children: unknown[] = []) => ({ component: 'Page', props: { title: 'Orders' }, children });

test('a valid tree normalizes unchanged', () => {
  const tree = page([
    { component: 'Section', props: { heading: 'Recent' }, children: [{ component: 'Text', props: { text: 'Hello' } }] },
  ]);
  const out = normalize(tree, ALLOWED);
  assert.deepEqual(out.problems, []);
  assert.deepEqual(names(out.root!), ['Page', 'Section', 'Text']);
});
test('an unknown component becomes a placeholder that carries its name and drops its children', () => {
  const out = normalize(page([{ component: 'Marquee', children: [{ component: 'Text' }] }]), ALLOWED);
  assert.deepEqual(out.unsupported, ['Marquee']);
  assert.deepEqual(out.root!.children, [{ component: UNSUPPORTED, props: { name: 'Marquee' } }]);
});
test('a core-owned component is a placeholder even though a registry may list it', () => {
  const out = normalize(page([{ component: 'LoginForm' }]), new Set([...ALLOWED, 'LoginForm']));
  assert.deepEqual(out.unsupported, ['LoginForm']);
});
test('a tree whose root is not a Page is refused', () => {
  assert.equal(normalize({ component: 'Section' }, ALLOWED).root, null);
  assert.equal(normalize(null, ALLOWED).problems[0]!.code, 'root');
});
test('depth over the limit refuses the whole tree', () => {
  let node: unknown = { component: 'Text' };
  for (let i = 0; i < 12; i++) node = { component: 'Stack', children: [node] };
  const out = normalize(page([node]), ALLOWED, { maxBytes: 100000, maxDepth: 12, maxNodes: 2000 });
  assert.equal(out.root, null);
  assert.equal(
    out.problems.some((p) => p.code === 'too_deep'),
    true,
  );
});
test('more nodes than the limit refuses the whole tree', () => {
  const kids = Array.from({ length: 10 }, () => ({ component: 'Text' }));
  assert.equal(normalize(page(kids), ALLOWED, { maxBytes: 100000, maxDepth: 12, maxNodes: 5 }).root, null);
});
test('a tree over the byte limit is refused before it is walked', () => {
  assert.equal(
    normalize(page([{ component: 'Text', props: { text: 'x'.repeat(500) } }]), ALLOWED, {
      maxBytes: 100,
      maxDepth: 12,
      maxNodes: 2000,
    }).problems[0]!.code,
    'too_large',
  );
});
test('named slots are walked and keep their names', () => {
  const out = normalize(
    { component: 'Page', children: { actions: [{ component: 'ActionButton' }], children: [{ component: 'Text' }] } },
    ALLOWED,
  );
  assert.deepEqual(Object.keys(out.root!.children as object), ['actions', 'children']);
});
test('text resolves exact locale, then language, then English, then the first key', () => {
  assert.equal(resolveText('plain', 'en-IN'), 'plain');
  assert.equal(resolveText({ 'en-IN': 'a', en: 'b' }, 'en-IN'), 'a');
  assert.equal(resolveText({ en: 'b', hi: 'c' }, 'en-IN'), 'b');
  assert.equal(resolveText({ en: 'b', hi: 'c' }, 'hi-IN'), 'c');
  assert.equal(resolveText({ fr: 'z', de: 'y' }, 'hi'), 'y');
  assert.equal(resolveText(42, 'en'), '');
});
test('text is returned as given and never evaluated', () => {
  const raw = '$' + '{process.exit(1)} <b>x</b>';
  assert.equal(resolveText(raw, 'en'), raw);
});
test('a key reference reads the plugin pack and an unknown key shows nothing instead of the key', () => {
  assert.equal(resolveText({ key: 'orders.col.number' }, 'en', { 'orders.col.number': 'Number' }), 'Number');
  assert.equal(resolveText({ key: 'orders.missing' }, 'en', {}), '');
  assert.equal(resolveText({ key: '__proto__' }, 'en', {}), '');
  assert.equal(resolveText({ key: 'x', en: 'y' }, 'en', { x: 'z' }), 'y');
});
