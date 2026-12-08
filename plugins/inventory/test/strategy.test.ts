import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import type { Level, Location } from '../src/allocate.ts';
import { allocateByPriority, buildInput, readChoices, type StrategyInput } from '../src/strategy.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const shapePath = path.resolve(here, '../../../packages/contracts/slot-shapes/allocation-strategy.json');
const referenceDir = path.resolve(here, '../../../packages/plugin-sdk/fixtures/slots/allocation-strategy');

type Step = { handler: string; input: StrategyInput; expect: { output?: unknown; error?: unknown } };
type ShapeCase = { id: string; steps: Step[] };
const shape = JSON.parse(readFileSync(shapePath, 'utf8')) as { cases: ShapeCase[] };

describe('allocateByPriority against the slot shape cases', () => {
  for (const shapeCase of shape.cases) {
    test(shapeCase.id, (t) => {
      for (const step of shapeCase.steps) {
        if (step.expect.error !== undefined) {
          t.skip('the built-in default has no error path');
          continue;
        }
        assert.deepEqual(allocateByPriority(step.input), step.expect.output);
      }
    });
  }
});

const place = (location_id: string, priority: number, available: Record<string, number>) => ({
  location_id,
  priority,
  available,
});
const line = (line_id: string, sku: string, quantity: number) => ({ line_id, sku, quantity });

describe('allocateByPriority behavior', () => {
  test('a priority tie goes to the lower location id', () => {
    const out = allocateByPriority({
      order_id: 'o',
      lines: [line('l1', 'A', 1)],
      locations: [place('b', 1, { A: 5 }), place('a', 1, { A: 5 })],
    });
    assert.equal(out.allocations[0]?.location_id, 'a');
  });

  test('a line is never split and an oversized line is unserved', () => {
    const out = allocateByPriority({
      order_id: 'o',
      lines: [line('l1', 'A', 5)],
      locations: [place('a', 0, { A: 3 }), place('b', 1, { A: 3 })],
    });
    assert.deepEqual(out, {
      allocations: [{ line_id: 'l1', location_id: null, quantity: 0 }],
      unfulfilled: ['l1'],
    });
  });

  test('two lines of one sku count stock down', () => {
    const out = allocateByPriority({
      order_id: 'o',
      lines: [line('l1', 'A', 3), line('l2', 'A', 3)],
      locations: [place('a', 0, { A: 5 })],
    });
    assert.deepEqual(out.unfulfilled, ['l2']);
    assert.equal(out.allocations[0]?.location_id, 'a');
  });
});

const scenarios: StrategyInput[] = [
  { order_id: 's1', lines: [line('l1', 'A', 1)], locations: [place('w1', 0, { A: 1 })] },
  { order_id: 's2', lines: [line('l1', 'A', 2)], locations: [place('w1', 0, { A: 5 }), place('w2', 1, { A: 5 })] },
  { order_id: 's3', lines: [line('l1', 'A', 2)], locations: [place('w1', 0, { A: 1 }), place('w2', 1, { A: 4 })] },
  { order_id: 's4', lines: [line('l1', 'A', 9)], locations: [place('w1', 0, { A: 4 }), place('w2', 1, { A: 4 })] },
  {
    order_id: 's5',
    lines: [line('l1', 'A', 3), line('l2', 'A', 3)],
    locations: [place('w1', 0, { A: 5 }), place('w2', 2, { A: 5 })],
  },
  {
    order_id: 's6',
    lines: [line('l1', 'A', 1), line('l2', 'B', 2), line('l3', 'C', 1)],
    locations: [place('w1', 0, { A: 1, B: 1 }), place('w2', 3, { A: 4, B: 4 })],
  },
];

describe('the default equals the SDK reference strategy', () => {
  test('six scenarios with distinct priorities give identical output', async () => {
    const host = await createTestkitAdapter().create();
    try {
      const loaded = await host.load(referenceDir);
      assert.equal(loaded.state, 'active', loaded.errors.join('; '));
      for (const scenario of scenarios) {
        const reference = await host.callHandler('ref-allocation-strategy', 'allocate', scenario);
        assert.deepEqual(reference, allocateByPriority(scenario), scenario.order_id);
      }
    } finally {
      await host.close();
    }
  });
});

const input: StrategyInput = {
  order_id: 'o',
  lines: [line('l1', 'A', 2), line('l2', 'B', 1)],
  locations: [place('a', 0, { A: 5, B: 0 }), place('b', 1, { A: 5, B: 3 })],
};
const good = allocateByPriority(input);
const clone = () => structuredClone(good);

const refusals: Array<[string, () => ReturnType<typeof clone>]> = [
  [
    'unknown location',
    () => {
      const o = clone();
      const first = o.allocations[0];
      assert.ok(first);
      first.location_id = 'nowhere';
      return o;
    },
  ],
  [
    'quantity below the line',
    () => {
      const o = clone();
      const first = o.allocations[0];
      assert.ok(first);
      first.quantity = 1;
      return o;
    },
  ],
  [
    'missing line',
    () => {
      const o = clone();
      o.allocations.pop();
      return o;
    },
  ],
  [
    'duplicated line',
    () => {
      const o = clone();
      const first = o.allocations[0];
      assert.ok(first);
      o.allocations[1] = { ...first };
      return o;
    },
  ],
  [
    'location short of stock',
    () => {
      const o = clone();
      o.allocations[1] = { line_id: 'l2', location_id: 'a', quantity: 1 };
      return o;
    },
  ],
  [
    'non-null allocation with quantity 0',
    () => {
      const o = clone();
      const first = o.allocations[0];
      assert.ok(first);
      first.quantity = 0;
      return o;
    },
  ],
  [
    'unfulfilled disagrees with nulls',
    () => {
      const o = clone();
      o.unfulfilled = ['l1'];
      return o;
    },
  ],
];

describe('readChoices', () => {
  test('accepts the default output', () => {
    assert.deepEqual(
      [...readChoices(input, good)],
      [
        ['l1', 'a'],
        ['l2', 'b'],
      ],
    );
  });
  for (const [name, make] of refusals) {
    test(`refuses ${name}`, () => {
      assert.throws(
        () => readChoices(input, make()),
        (error) =>
          (error as { code?: string }).code === 'unavailable' &&
          (error as { details?: { reason?: string } }).details?.reason === 'allocation_strategy_invalid',
      );
    });
  }
});

const location = (name: string, priority: number, active = true): Location => ({ name, priority, active });
const level = (variant: string, loc: string, available: number, extra: Partial<Level> = {}): Level => ({
  id: `${variant}@${loc}`,
  variant_id: variant,
  location_id: loc,
  available,
  manage_inventory: true,
  allow_backorder: false,
  ...extra,
});

describe('buildInput', () => {
  const lines = [
    { variant_id: 'v1', quantity: 2 },
    { variant_id: 'v2', quantity: 1 },
  ];
  test('drops unmanaged variants and inactive locations and clamps negative stock', () => {
    const built = buildInput(
      'attempt-1',
      lines,
      [location('main', 0), location('closed', 1, false)],
      [level('v1', 'main', -4), level('v1', 'closed', 9), level('v2', 'main', 5, { manage_inventory: false })],
    );
    assert.deepEqual(built, {
      order_id: 'attempt-1',
      lines: [{ line_id: 'v1', sku: 'v1', quantity: 2 }],
      locations: [{ location_id: 'main', priority: 0, available: { v1: 0, v2: 5 } }],
    });
  });
  test('returns null when no managed line remains', () => {
    assert.equal(
      buildInput('a', lines, [location('main', 0)], [level('v1', 'main', 1, { manage_inventory: false })]),
      null,
    );
  });
});
