import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { checkQuantity, checkRuleShape } from '../src/quantity.ts';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('checkQuantity', () => {
  test('without a rule only a positive integer is valid', () => {
    assert.equal(checkQuantity(1, null), null);
    assert.equal(checkQuantity(7, null), null);
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(checkQuantity(bad, null), 'not_positive', String(bad));
    }
  });

  test('min, max and increment are each reported by name', () => {
    const rule = { min: 2, max: 10, increment: 2 };
    const cases: Array<[number, ReturnType<typeof checkQuantity>]> = [
      [1, 'below_min'],
      [2, null],
      [3, 'not_increment'],
      [4, null],
      [9, 'not_increment'],
      [10, null],
      [11, 'above_max'],
      [12, 'above_max'],
    ];
    for (const [quantity, expected] of cases) {
      assert.equal(checkQuantity(quantity, rule), expected, `quantity ${quantity}`);
    }
  });

  test('a rule with no maximum allows any quantity on the increment grid', () => {
    const rule = { min: 1, max: null, increment: 5 };
    assert.equal(checkQuantity(1, rule), null);
    assert.equal(checkQuantity(2, rule), 'not_increment');
    assert.equal(checkQuantity(6, rule), null);
    assert.equal(checkQuantity(1001, rule), null);
  });

  test('the increment grid starts at the minimum, not at zero', () => {
    const rule = { min: 3, max: null, increment: 3 };
    assert.equal(checkQuantity(3, rule), null);
    assert.equal(checkQuantity(6, rule), null);
    assert.equal(checkQuantity(4, rule), 'not_increment');
    const offset = { min: 5, max: null, increment: 4 };
    assert.equal(checkQuantity(9, offset), null);
    assert.equal(checkQuantity(8, offset), 'not_increment');
  });
});

describe('checkRuleShape', () => {
  test('accepts a sound rule and names the broken field otherwise', () => {
    assert.equal(checkRuleShape({ min: 1, max: null, increment: 1 }), null);
    assert.equal(checkRuleShape({ min: 2, max: 2, increment: 1 }), null);
    assert.equal(checkRuleShape({ min: 0, max: null, increment: 1 }), 'min');
    assert.equal(checkRuleShape({ min: 3, max: 2, increment: 1 }), 'max');
    assert.equal(checkRuleShape({ min: 1, max: null, increment: 0 }), 'increment');
    assert.equal(checkRuleShape({ min: 1.5, max: null, increment: 1 }), 'min');
  });
});

function record(value: unknown): Record<string, unknown> {
  assert.ok(typeof value === 'object' && value !== null && !Array.isArray(value), 'expected an object');
  return Object.fromEntries(Object.entries(value));
}

async function failure(run: () => Promise<unknown>): Promise<{ code: unknown; details: unknown }> {
  try {
    await run();
  } catch (error) {
    const found = record(error);
    return { code: found.code, details: found.details };
  }
  throw new Error('expected the call to fail');
}

async function withHost(
  run: (host: Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>) => Promise<void>,
): Promise<void> {
  const host = await createTestkitAdapter().create();
  try {
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

const route = (host: Host, method: string, pathName: string, body: unknown = null) =>
  host.callRoute('pricing', { method, path: pathName, params: {}, query: {}, headers: {}, body });

describe('quantity rules through the plugin', () => {
  test('PUT /quantity-rules stores a rule and refuses a broken one', async () => {
    await withHost(async (host) => {
      const ok = await route(host, 'PUT', '/quantity-rules/v1', { min: 2, max: 10, increment: 2 });
      assert.ok(ok.status < 300);
      const defaults = await route(host, 'PUT', '/quantity-rules/v2', { min: 1 });
      assert.ok(defaults.status < 300);
      assert.equal(record(defaults.body).increment, 1);
      assert.equal(record(defaults.body).max, null);
      for (const body of [{ min: 0 }, { min: 3, max: 2 }, { min: 1, increment: 0 }, { min: '2' }]) {
        const bad = await route(host, 'PUT', '/quantity-rules/v3', body);
        assert.equal(bad.status, 400, JSON.stringify(body));
      }
    });
  });

  test('priceLines names the variant and each broken rule, and reports it before any price lookup', async () => {
    await withHost(async (host) => {
      await route(host, 'PUT', '/prices', { variant_id: 'v1', currency: 'USD', amount: '1000' });
      await route(host, 'PUT', '/quantity-rules/v1', { min: 2, max: 10, increment: 2 });
      const call =
        (quantity: number, variant = 'v1') =>
        () =>
          host.callHandler('pricing', 'priceLines', {
            currency: 'USD',
            lines: [{ variant_id: variant, quantity }],
          });
      const cases: Array<[number, string]> = [
        [1, 'below_min'],
        [3, 'not_increment'],
        [12, 'above_max'],
      ];
      for (const [quantity, ruleName] of cases) {
        const error = await failure(call(quantity));
        assert.equal(error.code, 'bad_input');
        assert.deepEqual(error.details, { variant_id: 'v1', rule: ruleName });
      }
      const ok = record(await call(4)());
      assert.equal(Array.isArray(ok.lines) ? ok.lines.length : 0, 1);
      await route(host, 'PUT', '/quantity-rules/noprice', { min: 5 });
      const early = await failure(call(1, 'noprice'));
      assert.deepEqual(early.details, { variant_id: 'noprice', rule: 'below_min' });
    });
  });

  test('a non-integer or non-positive quantity is bad_input even with no rule row', async () => {
    await withHost(async (host) => {
      await route(host, 'PUT', '/prices', { variant_id: 'v1', currency: 'USD', amount: '1000' });
      for (const quantity of [0, -2, 1.5]) {
        const error = await failure(() =>
          host.callHandler('pricing', 'priceLines', {
            currency: 'USD',
            lines: [{ variant_id: 'v1', quantity }],
          }),
        );
        assert.equal(error.code, 'bad_input', String(quantity));
      }
    });
  });

  test('each price write and delete emits one price.changed carrying ids and currency only', async () => {
    await withHost(async (host) => {
      const created = record(
        (await route(host, 'PUT', '/prices', { variant_id: 'v1', currency: 'USD', amount: '1000' })).body,
      );
      const changed = async () => (await host.emitted()).filter((event) => event.name === 'price.changed');
      assert.equal((await changed()).length, 1);
      assert.deepEqual((await changed())[0]?.payload, { variant_id: 'v1', currency: 'USD' });
      // Same full key conflicts; a new tier is a separate write that also emits.
      await route(host, 'PUT', '/prices', { variant_id: 'v1', currency: 'USD', amount: '900', min_quantity: 10 });
      assert.equal((await changed()).length, 2);
      const gone = await host.callRoute('pricing', {
        method: 'DELETE',
        path: `/prices/${String(created.id)}`,
        params: {},
        query: {},
        headers: {},
        body: null,
      });
      assert.ok(gone.status < 300);
      assert.equal((await changed()).length, 3);
      for (const event of await changed()) {
        assert.deepEqual(Object.keys(record(event.payload)).sort(), ['currency', 'variant_id']);
      }
    });
  });
});
