import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildQuery,
  type Fetcher,
  fillRoute,
  isDeclaredRoute,
  pick,
  planFetches,
  runFetches,
  type SourceRef,
} from '../src/screens/bindings.ts';

test('pick reads nested own properties and array indexes', () => {
  const row = { customer: { name: 'Asha' }, lines: [{ sku: 'A' }, { sku: 'B' }] };
  assert.equal(pick(row, 'customer.name'), 'Asha');
  assert.equal(pick(row, 'lines.1.sku'), 'B');
  assert.equal(pick(row, 'lines.01.sku'), undefined);
});
test('pick refuses prototype segments and inherited names', () => {
  const row = { a: { b: 1 } };
  for (const path of ['__proto__', 'a.__proto__', 'constructor', 'a.constructor.name', 'prototype', 'a.toString']) {
    assert.equal(pick(row, path), undefined, path);
  }
  assert.equal(pick(JSON.parse('{"__proto__":{"x":1}}'), '__proto__.x'), undefined);
});
test('pick returns undefined for empty or oversized paths', () => {
  assert.equal(pick({ a: 1 }, ''), undefined);
  assert.equal(pick({ a: 1 }, 'a..b'), undefined);
  assert.equal(pick({ a: 1 }, 'a'.repeat(201)), undefined);
});
test('only api and plugin routes of plain characters are declared routes', () => {
  assert.equal(isDeclaredRoute('/plugins/catalog/products'), true);
  assert.equal(isDeclaredRoute('/api/screens/:key/published'), true);
  for (const bad of [
    'https://evil.test/api/x',
    '//evil.test/api/x',
    '/admin/x',
    '/api/../secret',
    '/api//x',
    '/api/x?y=1',
    '/api/x#y',
    '/api/x y',
    5,
    '',
  ]) {
    assert.equal(isDeclaredRoute(bad), false, String(bad));
  }
});
test('route parameters are filled and encoded, and a missing one fails the source', () => {
  assert.equal(fillRoute('/plugins/orders/orders/:id', { id: 'a b/c' }), '/plugins/orders/orders/a%20b%2Fc');
  assert.equal(fillRoute('/plugins/orders/orders/:id', {}), null);
});
test('query values are constants or page parameters and nothing else', () => {
  assert.equal(buildQuery({ limit: 25, status: 'paid' }, {}), '?limit=25&status=paid');
  assert.equal(buildQuery({ order: { param: 'id' } }, { id: '7' }), '?order=7');
  assert.equal(buildQuery({ order: { param: 'missing' } }, {}), null);
  assert.equal(buildQuery({ x: { param: 'id', extra: 1 } }, { id: '7' }), null);
  assert.equal(buildQuery({ 'Bad Key': 1 }, {}), null);
  assert.equal(buildQuery({ x: { toString: 'x' } }, {}), null);
});
test('planFetches builds GET plans and reports a refused source without dropping the others', () => {
  const sources = new Map<string, SourceRef>([
    ['orders', { route: '/plugins/orders/orders/:id', query: { limit: 5 } }],
    ['bad', { route: 'https://evil.test/x' }],
  ]);
  const out = planFetches(sources, { id: '9' }, 8);
  assert.deepEqual(out.plans, [{ id: 'orders', method: 'GET', url: '/plugins/orders/orders/9?limit=5' }]);
  assert.deepEqual(out.errors, [{ id: 'bad', code: 'route' }]);
});
test('planFetches enforces the source count limit', () => {
  const sources = new Map<string, SourceRef>([
    ['a', { route: '/api/a' }],
    ['b', { route: '/api/b' }],
    ['c', { route: '/api/c' }],
  ]);
  const out = planFetches(sources, {}, 2);
  assert.equal(out.plans.length, 2);
  assert.deepEqual(out.errors, [{ id: 'c', code: 'too_many' }]);
});
test('runFetches requests only the planned urls and keeps one failure from touching another source', async () => {
  const seen: string[] = [];
  const fetcher: Fetcher = async (url) => {
    seen.push(url);
    if (url.includes('down')) throw new Error('offline');
    return { ok: !url.includes('denied'), status: url.includes('denied') ? 403 : 200, json: async () => ({ url }) };
  };
  const plans = [
    { id: 'a', method: 'GET' as const, url: '/api/a' },
    { id: 'b', method: 'GET' as const, url: '/api/denied' },
    { id: 'c', method: 'GET' as const, url: '/api/down' },
  ];
  const out = await runFetches(plans, fetcher, new AbortController().signal);
  assert.deepEqual(seen.sort(), ['/api/a', '/api/denied', '/api/down']);
  assert.deepEqual(out.get('a'), { status: 'ready', data: { url: '/api/a' } });
  assert.deepEqual(out.get('b'), { status: 'error', code: 403 });
  assert.deepEqual(out.get('c'), { status: 'error', code: 'network' });
});
