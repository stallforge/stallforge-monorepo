import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDescription, safeHttpsUrl } from '../src/lib/description.ts';

const only = (text) => parseDescription(text)[0];

test('paragraphs split on blank lines and lists on dash or star lines', () => {
  const blocks = parseDescription('First line\ncontinues.\n\n- one\n- **two**\n* three');
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks[0], { type: 'p', inlines: [{ text: 'First line continues.' }] });
  assert.equal(blocks[1].type, 'ul');
  assert.equal(blocks[1].items.length, 3);
  assert.deepEqual(blocks[1].items[1], [{ strong: 'two' }]);
});

test('strong and em, with unmatched markers left literal', () => {
  assert.deepEqual(only('a **b** and *c*').inlines, [{ text: 'a ' }, { strong: 'b' }, { text: ' and ' }, { em: 'c' }]);
  assert.deepEqual(only('2 * 3 = 6 and **open').inlines, [{ text: '2 * 3 = 6 and **open' }]);
});

test('https links become links and a label loses its markers', () => {
  assert.deepEqual(only('[Care **guide**](https://example.test/care)').inlines, [
    { link: { href: 'https://example.test/care', label: 'Care guide' } },
  ]);
  assert.deepEqual(only('See https://example.test/a.').inlines, [
    { text: 'See ' },
    { link: { href: 'https://example.test/a', label: 'https://example.test/a' } },
    { text: '.' },
  ]);
});

test('every other scheme and form stays literal text', () => {
  for (const href of [
    'javascript:alert(1)',
    'data:text/html,hi',
    'http://example.test/x',
    '//evil.example.test/x',
    'https://user:pw@example.test/',
    'https://localhost/x',
  ]) {
    const inlines = only(`[x](${href})`).inlines;
    assert.ok(
      inlines.every((part) => !('link' in part)),
      href,
    );
  }
  assert.equal(safeHttpsUrl('javascript:alert(1)'), null);
});

test('markup characters pass through as text because only data is returned', () => {
  assert.deepEqual(only('<script>alert(1)</script> & <b>x</b>').inlines, [
    { text: '<script>alert(1)</script> & <b>x</b>' },
  ]);
});

test('input over the limit is cut at a block boundary', () => {
  const block = 'word '.repeat(1000).trim();
  const blocks = parseDescription(`${block}\n\n`.repeat(10));
  assert.ok(blocks.length < 10 && blocks.length >= 1);
  for (const item of blocks) assert.equal(item.type, 'p');
});
