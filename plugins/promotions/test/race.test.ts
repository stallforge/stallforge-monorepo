import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { memoryPromotions, summary } from './support/memory-ctx.ts';

const reasonOf = (error: unknown) => (error as { details?: { reason?: string } }).details?.reason;

describe('concurrent redemption on the reference store', () => {
  test('20 concurrent applies on 20 carts for a usage limit 5 code give exactly 5 successes', async () => {
    const carts = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`cart_${i}`, summary()]));
    const m = memoryPromotions({ carts });
    const id = await m.createCode({ code: 'FIVE', type: 'percentage', value: '1000', usage_limit: 5 });
    const results = await Promise.allSettled(
      Object.keys(carts).map((cartId) => m.call('applyCodeService', { cart_id: cartId, code: 'FIVE' })),
    );
    const fulfilled = results.filter((result) => result.status === 'fulfilled').length;
    const exhausted = results.filter(
      (result) => result.status === 'rejected' && reasonOf(result.reason) === 'code_exhausted',
    ).length;
    assert.equal(fulfilled, 5);
    assert.equal(exhausted, 15);
    assert.equal((await m.code(id)).uses_remaining, 0);
    assert.equal(m.count('code_uses'), 5);
    assert.equal(m.adjustments.size, 5);
  });

  test('10 concurrent applies by one customer on 10 carts for a two-per-customer code give exactly 2', async () => {
    const carts = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`cart_${i}`, summary('cus_fake')]));
    const m = memoryPromotions({ carts });
    await m.createCode({ code: 'TWICE', type: 'percentage', value: '1000', max_per_customer: 2 });
    const results = await Promise.allSettled(
      Object.keys(carts).map((cartId) => m.call('applyCodeService', { cart_id: cartId, code: 'TWICE' })),
    );
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 2);
    for (const result of results) {
      if (result.status === 'rejected') assert.equal((result.reason as { code?: string }).code, 'conflict');
    }
    assert.equal(m.count('code_uses'), 2);
  });

  test('a cart that refuses the adjustment gets its claim and use back', async () => {
    const m = memoryPromotions({ carts: { cart_a: summary() }, failSetAdjustments: true });
    const id = await m.createCode({ code: 'ROLLBACK', type: 'percentage', value: '1000', usage_limit: 3 });
    await assert.rejects(
      m.call('applyCodeService', { cart_id: 'cart_a', code: 'ROLLBACK' }),
      (error: { code?: string }) => error.code === 'unavailable',
    );
    assert.equal(m.count('code_uses'), 0);
    assert.equal((await m.code(id)).uses_remaining, 3);
    assert.deepEqual(
      m.audit.filter((entry) => entry.action === 'promotions.apply_rollback'),
      [],
    );
  });
});
