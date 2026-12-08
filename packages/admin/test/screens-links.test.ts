import assert from 'node:assert/strict';
import test from 'node:test';
import { safeLink } from '../src/screens/links.ts';

test('an admin route id is accepted', () =>
  assert.deepEqual(safeLink('route:orders.detail'), { kind: 'route', id: 'orders.detail' }));
test('an admin path with a query is accepted', () =>
  assert.deepEqual(safeLink('/sell/orders?status=paid'), { kind: 'path', href: '/sell/orders?status=paid' }));
test('an https address opens with noopener', () => {
  assert.deepEqual(safeLink('https://example.test/docs'), {
    kind: 'external',
    href: 'https://example.test/docs',
    rel: 'noopener noreferrer',
    target: '_blank',
  });
});
test('an https address with a port and a fragment is accepted', () =>
  assert.equal(safeLink('https://example.test:8443/a#b')?.kind, 'external'));

for (const value of [
  'javascript:alert(1)',
  'JaVaScRiPt:alert(1)',
  'data:text/html,<b>x</b>',
  'vbscript:msgbox(1)',
  'http://example.test/',
  'file:///etc/passwd',
  'blob:https://example.test/x',
  'mailto:a@example.test',
]) {
  test(`the scheme in ${JSON.stringify(value)} is refused`, () => assert.equal(safeLink(value), null));
}

test('a tab inside a scheme is refused', () => assert.equal(safeLink('java\tscript:alert(1)'), null));
test('a newline or a null character in an address is refused', () => {
  assert.equal(safeLink('https://example.test/a\nb'), null);
  assert.equal(safeLink('https://example.test/\u0000'), null);
});
test('protocol-relative and backslash forms are refused', () => {
  for (const value of ['//evil.test', '///evil.test', '/\\evil.test', '\\\\evil.test']) {
    assert.equal(safeLink(value), null, value);
  }
});
test('empty, blank and non-text values are refused', () => {
  for (const value of ['', '   ', null, undefined, 42, {}]) assert.equal(safeLink(value), null);
});
test('credentials in an address are refused', () => assert.equal(safeLink('https://user:pw@example.test/'), null));
test('a parent segment, plain or encoded, is refused', () => {
  assert.equal(safeLink('/a/../b'), null);
  assert.equal(safeLink('/a/%2e%2e/b'), null);
});
test('a route id with an upper case letter or a space is refused', () => {
  assert.equal(safeLink('route:Orders'), null);
  assert.equal(safeLink('route:orders detail'), null);
});
