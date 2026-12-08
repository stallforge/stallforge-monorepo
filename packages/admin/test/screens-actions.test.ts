import assert from 'node:assert/strict';
import test from 'node:test';
import { type ActionDef, outcomeOf, planAction } from '../src/screens/actions.ts';

const transition: ActionDef = {
  route: '/plugins/orders/orders/:id/transition',
  method: 'POST',
  body: { dimension: 'order', to: 'canceled' },
  confirm: { title: 'Cancel order?', text: 'This cannot be undone.', confirmLabel: 'Cancel order' },
  successText: 'Order cancelled.',
};

test('the route parameter comes from the row and the body from declared fields only', () => {
  const plan = planAction(transition, { id: 'ord_1', secret: 'x' }, {}, () => 'key-1')!;
  assert.equal(plan.url, '/plugins/orders/orders/ord_1/transition');
  assert.equal(plan.body, '{"dimension":"order","to":"canceled"}');
  assert.equal(plan.headers['idempotency-key'], 'key-1');
  assert.equal(plan.needsConfirm, true);
});
test('a body field can bind to the row through a dotted path', () => {
  const plan = planAction(
    { route: '/api/x/:id', method: 'PUT', body: { name: { bind: 'customer.name' } } },
    { id: '1', customer: { name: 'Asha' } },
    {},
    () => 'k',
  )!;
  assert.equal(plan.body, '{"name":"Asha"}');
});
test('a binding to a missing or prototype path leaves the field out', () => {
  const plan = planAction(
    { route: '/api/x', method: 'POST', body: { a: { bind: 'nope' }, b: { bind: '__proto__' } } },
    {},
    {},
    () => 'k',
  )!;
  assert.equal(plan.body, '{}');
});
test('each plan gets its own idempotency key', () => {
  let n = 0;
  const key = () => `k${++n}`;
  assert.notEqual(
    planAction(transition, { id: '1' }, {}, key)!.headers['idempotency-key'],
    planAction(transition, { id: '1' }, {}, key)!.headers['idempotency-key'],
  );
});
test('a route outside the declared prefixes or with a missing parameter gives no plan', () => {
  assert.equal(
    planAction({ route: '/admin/x', method: 'POST' }, {}, {}, () => 'k'),
    null,
  );
  assert.equal(
    planAction({ route: 'https://evil.test/api/x', method: 'POST' }, {}, {}, () => 'k'),
    null,
  );
  assert.equal(
    planAction(transition, {}, {}, () => 'k'),
    null,
  );
});
test('a method outside the mutating set gives no plan', () => {
  assert.equal(
    planAction({ route: '/api/x', method: 'GET' as 'POST' }, {}, {}, () => 'k'),
    null,
  );
});
test('an action without a body sends no content type', () => {
  const plan = planAction({ route: '/plugins/catalog/tags/:id', method: 'DELETE' }, { id: 't1' }, {}, () => 'k')!;
  assert.equal(plan.body, undefined);
  assert.equal('content-type' in plan.headers, false);
});
test('success shows the declared text and failure shows the server message cut to 300 characters', async () => {
  assert.deepEqual(await outcomeOf({ ok: true, status: 200, json: async () => ({}) }, transition), {
    ok: true,
    text: 'Order cancelled.',
  });
  const long = 'x'.repeat(400);
  const failed = await outcomeOf(
    { ok: false, status: 409, json: async () => ({ error: { message: long } }) },
    transition,
  );
  assert.deepEqual(failed, { ok: false, text: 'x'.repeat(300) });
  const bare = await outcomeOf(
    {
      ok: false,
      status: 500,
      json: async () => {
        throw new Error('no body');
      },
    },
    transition,
  );
  assert.deepEqual(bare, { ok: false, text: 'The request failed (500).' });
});
