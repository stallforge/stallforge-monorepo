import assert from 'node:assert/strict';
import { LIMITS, spec } from './helpers.mjs';

const OK = `async ok() { return { ok: true }; }`;
const BOOM = `async fail() { throw new Error('boom'); },\n${OK}`;
const routes = {
  routes: [{ method: 'GET', path: '/items/:id', handler: 'getItem', policy: 'items:read' }],
  policies: [{ resource: 'items', operations: ['read'] }],
};
export const guardCases = [];
const add = (id, run) => guardCases.push({ group: 'guard', id, limits: LIMITS, run });

add('domain-errors-do-not-open-the-breaker', async ({ host, up, rejects }) => {
  await up(
    spec('g-domain', `async miss() { throw Object.assign(new Error('missing'), { code: 'not_found' }); },\n${OK}`),
  );
  for (let i = 0; i < 8; i += 1) await rejects(host.callHandler('g-domain', 'miss'), 'not_found');
  assert.equal(await host.state('g-domain'), 'active');
  assert.deepEqual(await host.callHandler('g-domain', 'ok'), { ok: true });
});

add('five-failures-in-a-row-deactivate-the-plugin', async ({ host, up, rejects }) => {
  await up(spec('g-fail', BOOM));
  const fails = async (count) => {
    for (let i = 0; i < count; i += 1) await rejects(host.callHandler('g-fail', 'fail'), 'handler_failed');
  };
  await fails(4);
  assert.deepEqual(await host.callHandler('g-fail', 'ok'), { ok: true });
  await fails(4);
  assert.equal(await host.state('g-fail'), 'active');
  await fails(1);
  assert.equal(await host.state('g-fail'), 'deactivated');
  await rejects(host.callHandler('g-fail', 'ok'), 'unavailable');
  assert.ok((await host.audit()).some((e) => e.plugin === 'g-fail' && e.action === 'plugin_deactivated'));
});

add('a-synchronous-throw-counts-as-a-failure-whatever-its-code', async ({ host, up, rejects }) => {
  await up(spec('g-sync', `fail() { throw Object.assign(new Error('sync'), { code: 'not_found' }); },\n${OK}`));
  for (let i = 0; i < 5; i += 1) await rejects(host.callHandler('g-sync', 'fail'), 'not_found');
  assert.equal(await host.state('g-sync'), 'deactivated');
  await rejects(host.callHandler('g-sync', 'ok'), 'unavailable');
});

add('a-handler-that-hangs-is-cut-off-and-counted', async ({ host, up, rejects }) => {
  await up(spec('g-hang', `async hang() { await new Promise(() => {}); },\n${OK}`));
  for (let i = 0; i < 5; i += 1) {
    const error = await rejects(host.callHandler('g-hang', 'hang'), 'handler_failed');
    assert.equal(error.details?.reason, 'timeout');
  }
  assert.equal(await host.state('g-hang'), 'deactivated');
});

add('a-long-synchronous-block-deactivates-at-once', async ({ host, up, rejects }) => {
  await up(
    spec(
      'g-block',
      `async spin() { const end = Date.now() + 120; while (Date.now() < end); return { done: true }; },\n${OK}`,
    ),
  );
  assert.deepEqual(await host.callHandler('g-block', 'spin'), { done: true });
  assert.equal(await host.state('g-block'), 'deactivated');
  await rejects(host.callHandler('g-block', 'ok'), 'unavailable');
});

add('other-plugins-keep-working-and-a-deactivated-route-answers-503', async ({ host, up, rejects }) => {
  await up(spec('g-bad', `${BOOM},\nasync getItem() { throw new Error('boom'); }`, routes));
  await up(spec('g-good', OK));
  for (let i = 0; i < 5; i += 1) await rejects(host.callHandler('g-bad', 'fail'), 'handler_failed');
  assert.deepEqual(await host.callHandler('g-good', 'ok'), { ok: true });
  const answer = await host.callRoute('g-bad', { method: 'GET', path: '/items/1' });
  assert.equal(answer.status, 503);
  assert.equal(answer.body.error.code, 'unavailable');
});
