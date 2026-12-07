import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  adminCall,
  cartWith,
  createCode,
  errorOf,
  getCode,
  rejectsWith,
  seedProduct,
  withPromotions,
} from './support/commerce.ts';

describe('admin code routes', () => {
  test('create answers 201 with the row and its targets; a duplicate code is a conflict', async () => {
    await withPromotions(async (host) => {
      const created = await createCode(host, {
        code: 'spring',
        type: 'percentage',
        value: '1500',
        label: 'Spring sale',
        usage_limit: 10,
        max_per_customer: 2,
        targets: [{ kind: 'product', target_id: 'prod_fake_1' }],
      });
      assert.equal(created.code, 'SPRING');
      assert.equal(created.active, true);
      assert.equal(created.usage_limit, 10);
      assert.equal(created.uses_remaining, 10);
      assert.deepEqual(created.targets, [{ kind: 'product', target_id: 'prod_fake_1' }]);
      const again = await adminCall(host, 'POST', '/codes', { code: 'SPRING', type: 'percentage', value: '100' });
      assert.equal(errorOf(again).code, 'conflict');
      assert.equal(errorOf(again).details?.reason, 'code_exists');
    });
  });

  test('list pages with a cursor and filters by active', async () => {
    await withPromotions(async (host) => {
      await createCode(host, { code: 'LIST-A', type: 'percentage', value: '100' });
      await createCode(host, { code: 'LIST-B', type: 'percentage', value: '100' });
      await createCode(host, { code: 'LIST-C', type: 'percentage', value: '100', active: false });
      const first = await adminCall(host, 'GET', '/codes', null, {}, { limit: '2' });
      assert.equal(first.status, 200, JSON.stringify(first.body));
      const page = first.body as { items: Array<{ code: string }>; next_cursor: string | null };
      assert.equal(page.items.length, 2);
      assert.equal(typeof page.next_cursor, 'string');
      const second = await adminCall(host, 'GET', '/codes', null, {}, { limit: '2', cursor: String(page.next_cursor) });
      const rest = second.body as { items: Array<{ code: string }>; next_cursor: string | null };
      assert.equal(rest.items.length, 1);
      assert.equal(rest.next_cursor, null);
      const active = await adminCall(host, 'GET', '/codes', null, {}, { active: 'true' });
      assert.deepEqual((active.body as { items: Array<{ code: string }> }).items.map((item) => item.code).sort(), [
        'LIST-A',
        'LIST-B',
      ]);
      const badLimit = await adminCall(host, 'GET', '/codes', null, {}, { limit: '500' });
      assert.equal(errorOf(badLimit).code, 'bad_input');
    });
  });

  test('get returns the targets and a missing code is not_found', async () => {
    await withPromotions(async (host) => {
      const created = await createCode(host, {
        code: 'GETME',
        type: 'fixed',
        value: '250',
        currency: 'USD',
        targets: [{ kind: 'category', target_id: 'cat_fake_1' }],
      });
      const got = await getCode(host, String(created.id));
      assert.equal(got.code, 'GETME');
      assert.deepEqual(got.targets, [{ kind: 'category', target_id: 'cat_fake_1' }]);
      const missing = await adminCall(host, 'GET', '/codes/nope', null, { id: 'nope' });
      assert.equal(errorOf(missing).code, 'not_found');
    });
  });

  test('update changes only the mutable fields', async () => {
    await withPromotions(async (host) => {
      const created = await createCode(host, { code: 'EDIT', type: 'percentage', value: '1000', currency: 'USD' });
      const id = String(created.id);
      const updated = await adminCall(
        host,
        'PUT',
        `/codes/${id}`,
        { label: 'Edited', min_subtotal: '2500', max_per_customer: 3, ends_local: '2099-01-01T00:00' },
        { id },
      );
      assert.equal(updated.status, 200, JSON.stringify(updated.body));
      const row = updated.body as Record<string, unknown>;
      assert.equal(row.label, 'Edited');
      assert.equal(row.min_subtotal, '2500');
      assert.equal(row.max_per_customer, 3);
      assert.equal(row.ends_at, '2099-01-01T00:00:00.000Z');
      for (const key of ['type', 'value', 'currency', 'usage_limit', 'targets', 'code']) {
        const refused = await adminCall(host, 'PUT', `/codes/${id}`, { [key]: 'x' }, { id });
        assert.equal(errorOf(refused).code, 'bad_input', key);
      }
      const backwards = await adminCall(host, 'PUT', `/codes/${id}`, { starts_local: '2099-06-01T00:00' }, { id });
      assert.equal(errorOf(backwards).code, 'bad_input');
    });
  });

  test('delete keeps the row inactive so the code can no longer be applied', async () => {
    await withPromotions(async (host) => {
      const p = await seedProduct(host, '1000');
      const cart = await cartWith(host, [[p.variantId, 1]]);
      const created = await createCode(host, { code: 'GONE', type: 'percentage', value: '1000' });
      const id = String(created.id);
      const deleted = await adminCall(host, 'DELETE', `/codes/${id}`, null, { id });
      assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
      assert.equal((await getCode(host, id)).active, false);
      await rejectsWith(
        host.callHandler('promotions', 'applyCodeService', { cart_id: cart.cartId, code: 'GONE' }),
        'not_found',
      );
    });
  });

  test('create rejects invalid bodies, customer group targets and targets on free shipping', async () => {
    await withPromotions(async (host) => {
      const bad: Array<[Record<string, unknown>, string | undefined]> = [
        [{ code: 'X1', type: 'percentage', value: '0' }, undefined],
        [{ code: 'X2', type: 'percentage', value: '10001' }, undefined],
        [{ code: 'X3', type: 'fixed', value: '100' }, undefined],
        [{ code: 'X4', type: 'fixed', value: '1234567890123456789', currency: 'USD' }, undefined],
        [{ code: 'X5', type: 'free_shipping', value: '100' }, undefined],
        [{ code: 'X6', type: 'percentage', value: '100', min_subtotal: '100' }, undefined],
        [{ code: 'X7', type: 'percentage', value: '100', usage_limit: 0 }, undefined],
        [{ code: 'X8', type: 'percentage', value: '100', max_per_customer: 101 }, undefined],
        [{ code: 'X9', type: 'bogus', value: '100' }, undefined],
        [{ code: 'X10', type: 'percentage', value: '100', surprise: true }, undefined],
        [{ code: 'X11', type: 'percentage', value: '100', starts_local: '2027-02-30T10:00' }, undefined],
        [
          {
            code: 'X12',
            type: 'percentage',
            value: '100',
            starts_local: '2027-06-02T00:00',
            ends_local: '2027-06-01T00:00',
          },
          undefined,
        ],
        [
          { code: 'X13', type: 'percentage', value: '100', targets: [{ kind: 'customer_group', target_id: 'g1' }] },
          'customer_group_targets_unavailable',
        ],
        [{ code: 'X14', type: 'free_shipping', targets: [{ kind: 'product', target_id: 'p1' }] }, undefined],
        [{ code: 'bad code', type: 'percentage', value: '100' }, undefined],
      ];
      for (const [body, reason] of bad) {
        const answer = await adminCall(host, 'POST', '/codes', body);
        assert.equal(errorOf(answer).code, 'bad_input', JSON.stringify(body));
        if (reason !== undefined) assert.equal(errorOf(answer).details?.reason, reason);
      }
    });
  });

  test('start and end text resolve in the time_zone setting', async () => {
    await withPromotions(async (host) => {
      host.setSetting('promotions', 'time_zone', 'America/New_York');
      const created = await createCode(host, {
        code: 'NYDAY',
        type: 'percentage',
        value: '100',
        starts_local: '2027-03-14T00:00',
        ends_local: '2027-03-15T00:00',
      });
      assert.equal(created.starts_at, '2027-03-14T05:00:00.000Z');
      assert.equal(created.ends_at, '2027-03-15T04:00:00.000Z');
      assert.equal(created.time_zone, 'America/New_York');
      assert.equal(created.starts_local, '2027-03-14T00:00');
      host.setSetting('promotions', 'time_zone', 'Mars/Base');
      const refused = await adminCall(host, 'POST', '/codes', {
        code: 'MARS',
        type: 'percentage',
        value: '100',
        starts_local: '2027-03-14T00:00',
      });
      assert.equal(errorOf(refused).code, 'not_configured');
    });
  });
});
