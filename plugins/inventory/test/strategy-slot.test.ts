import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { makePluginDir } from '#sdk/testkit';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCATION = 'main';

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

async function withHost(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create();
  try {
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

async function stock(
  host: Host,
  variantId: string,
  available: number,
  extras: {
    manage_inventory?: boolean;
    allow_backorder?: boolean;
    location_id?: string;
  } = {},
) {
  const answer = await host.callRoute('inventory', {
    method: 'PUT',
    path: '/levels',
    params: {},
    query: {},
    headers: {},
    body: {
      variant_id: variantId,
      location_id: extras.location_id ?? LOCATION,
      available,
      manage_inventory: extras.manage_inventory ?? true,
      allow_backorder: extras.allow_backorder ?? false,
    },
  });
  assert.ok(answer.status === 200 || answer.status === 201, JSON.stringify(answer.body));
}

async function place(host: Host, name: string, priority: number, active = true) {
  const answer = await host.callRoute('inventory', {
    method: 'PUT',
    path: '/locations',
    params: {},
    query: {},
    headers: {},
    body: { name, priority, active },
  });
  assert.ok(answer.status === 200 || answer.status === 201, JSON.stringify(answer.body));
}

async function levelsOf(host: Host, variantId: string) {
  const answer = await host.callRoute('inventory', {
    method: 'GET',
    path: '/levels',
    params: {},
    query: { variant_id: variantId },
    headers: {},
    body: null,
  });
  assert.equal(answer.status, 200);
  return (answer.body as { items: Array<{ location_id: string; available: number }> }).items;
}

function strategyDir(name: string, allocateBody: string): string {
  return makePluginDir({
    manifest: {
      manifest_version: 0,
      name,
      version: '0.1.0',
      license: 'Apache-2.0',
      type: 'allocation-strategy',
      sdk: '^0.4.0',
      entry: 'index.mjs',
      capabilities: ['data:own'],
      tables: [{ name: 'seen', columns: [{ name: 'payload', type: 'json' }] }],
      slots: [{ slot: 'allocation-strategy', mode: 'exclusive' }],
    },
    files: {
      'index.mjs': [
        'export default { async activate() {}, async dispose() {} };',
        'export const handlers = {',
        '  async allocate(input, ctx) {',
        "    await ctx.sdk.data.insert({ table: 'seen', row: { payload: input } });",
        allocateBody,
        '  },',
        '  async seen(_input, ctx) {',
        "    return { items: (await ctx.sdk.data.list({ table: 'seen', limit: 50 })).items.map((row) => row.payload) };",
        '  },',
        '};',
      ].join('\n'),
    },
  });
}

const preferLast = [
  '    const places = [...input.locations].sort((a, b) => b.priority - a.priority);',
  '    const allocations = []; const unfulfilled = [];',
  '    for (const line of input.lines) {',
  '      const spot = places.find((p) => (p.available[line.sku] ?? 0) >= line.quantity);',
  '      if (spot) allocations.push({ line_id: line.line_id, location_id: spot.location_id, quantity: line.quantity });',
  '      else { allocations.push({ line_id: line.line_id, location_id: null, quantity: 0 }); unfulfilled.push(line.line_id); }',
  '    }',
  '    return { allocations, unfulfilled };',
].join('\n');

test('with no strategy plugin a hold reserves from the lowest priority location', async () => {
  await withHost(async (host) => {
    await place(host, 'overflow', 5);
    await stock(host, 'v1', 5);
    await stock(host, 'v1', 5, { location_id: 'overflow' });
    const held = (await host.callHandler('inventory', 'reserve', {
      attempt_id: 'att-default',
      lines: [{ variant_id: 'v1', quantity: 2 }],
      hold_seconds: 60,
    })) as { lines: Array<{ location_id: string }> };
    assert.equal(held.lines[0]?.location_id, LOCATION);
    const levels = await levelsOf(host, 'v1');
    assert.equal(levels.find((row) => row.location_id === LOCATION)?.available, 3);
    assert.equal(levels.find((row) => row.location_id === 'overflow')?.available, 5);
  });
});

test('a strategy plugin that prefers the highest priority reserves from overflow', async () => {
  await withHost(async (host) => {
    await place(host, 'overflow', 5);
    await place(host, 'closed', 9, false);
    await stock(host, 'v1', 5);
    await stock(host, 'v1', 5, { location_id: 'overflow' });
    const loaded = await host.load(strategyDir('prefer-last', preferLast));
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    assert.equal((host as Host & { state: (name: string) => string }).state('inventory'), 'active');

    const held = (await host.callHandler('inventory', 'reserve', {
      attempt_id: 'att-prefer',
      lines: [{ variant_id: 'v1', quantity: 2 }],
      hold_seconds: 60,
    })) as { lines: Array<{ location_id: string }> };
    assert.equal(held.lines[0]?.location_id, 'overflow');
    const levels = await levelsOf(host, 'v1');
    assert.equal(levels.find((row) => row.location_id === LOCATION)?.available, 5);
    assert.equal(levels.find((row) => row.location_id === 'overflow')?.available, 3);

    const seen = (await host.callHandler('prefer-last', 'seen', {})) as {
      items: Array<{
        order_id: string;
        lines: Array<{ line_id: string; sku: string }>;
        locations: Array<{ location_id: string }>;
      }>;
    };
    assert.equal(seen.items.length, 1);
    const input = seen.items[0];
    assert.ok(input);
    assert.equal(input.order_id, 'att-prefer');
    assert.equal(input.lines[0]?.sku, 'v1');
    assert.equal(input.lines[0]?.line_id, 'v1');
    assert.deepEqual(input.locations.map((place) => place.location_id).sort(), ['main', 'overflow']);
  });
});

test('an unmanaged variant is not sent to the strategy', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 5, { manage_inventory: false });
    const loaded = await host.load(strategyDir('prefer-unmanaged', preferLast));
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    const held = (await host.callHandler('inventory', 'reserve', {
      attempt_id: 'att-unmanaged',
      lines: [{ variant_id: 'v1', quantity: 2 }],
      hold_seconds: 60,
    })) as { lines: unknown[] };
    assert.equal(held.lines.length, 0);
    const seen = (await host.callHandler('prefer-unmanaged', 'seen', {})) as { items: unknown[] };
    assert.equal(seen.items.length, 0);
  });
});

test('a repeated reserve with the same attempt id does not call the strategy again', async () => {
  await withHost(async (host) => {
    await place(host, 'overflow', 5);
    await stock(host, 'v1', 5);
    await stock(host, 'v1', 5, { location_id: 'overflow' });
    const loaded = await host.load(strategyDir('prefer-repeat', preferLast));
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    const first = (await host.callHandler('inventory', 'reserve', {
      attempt_id: 'att-repeat',
      lines: [{ variant_id: 'v1', quantity: 2 }],
      hold_seconds: 60,
    })) as { lines: Array<{ location_id: string }> };
    assert.equal(first.lines[0]?.location_id, 'overflow');
    const second = (await host.callHandler('inventory', 'reserve', {
      attempt_id: 'att-repeat',
      lines: [{ variant_id: 'v1', quantity: 2 }],
      hold_seconds: 60,
    })) as { lines: Array<{ location_id: string }> };
    assert.equal(second.lines[0]?.location_id, 'overflow');
    const seen = (await host.callHandler('prefer-repeat', 'seen', {})) as { items: unknown[] };
    assert.equal(seen.items.length, 1);
  });
});

async function rows(host: Host, pathName: string, variantId = 'v1') {
  const answer = await host.callRoute('inventory', {
    method: 'GET',
    path: pathName,
    params: {},
    query: { variant_id: variantId },
    headers: {},
    body: null,
  });
  assert.equal(answer.status, 200);
  return answer.body;
}

const bodies = {
  preferLast,
  ghost:
    "    return { allocations: input.lines.map((l) => ({ line_id: l.line_id, location_id: 'nowhere', quantity: l.quantity })), unfulfilled: [] };",
  short:
    "    return { allocations: input.lines.map((l) => ({ line_id: l.line_id, location_id: 'main', quantity: l.quantity })), unfulfilled: [] };",
  partial:
    "    return { allocations: input.lines.map((l) => ({ line_id: l.line_id, location_id: 'main', quantity: 1 })), unfulfilled: [] };",
  mismatch:
    '    return { allocations: input.lines.map((l) => ({ line_id: l.line_id, location_id: null, quantity: 0 })), unfulfilled: [] };',
  unserved:
    '    return { allocations: input.lines.map((l) => ({ line_id: l.line_id, location_id: null, quantity: 0 })), unfulfilled: input.lines.map((l) => l.line_id) };',
  boom: "    throw Object.assign(new Error('down'), { code: 'unavailable' });",
};

const reserveArgs = (attempt: string, quantity: number) => ({
  attempt_id: attempt,
  lines: [{ variant_id: 'v1', quantity }],
  hold_seconds: 60,
});

const failures: Array<[string, keyof typeof bodies, number, string]> = [
  ['ghost', 'ghost', 5, 'allocation_strategy_invalid'],
  ['short', 'short', 1, 'allocation_strategy_invalid'],
  ['partial', 'partial', 5, 'allocation_strategy_invalid'],
  ['mismatch', 'mismatch', 5, 'allocation_strategy_invalid'],
  ['boom', 'boom', 5, 'allocation_strategy_failed'],
];

for (const [name, key, onHand, reason] of failures) {
  test(`a ${name} strategy fails the hold and changes nothing`, async () => {
    await withHost(async (host) => {
      await stock(host, 'v1', onHand);
      const loaded = await host.load(strategyDir(`strategy-${name}`, bodies[key]));
      assert.equal(loaded.state, 'active', loaded.errors.join('; '));
      const before = [await rows(host, '/levels'), await rows(host, '/movements')];
      await assert.rejects(
        () => host.callHandler('inventory', 'reserve', reserveArgs(`att-${name}`, 2)),
        (error) =>
          (error as { code?: string }).code === 'unavailable' &&
          (error as { details?: { reason?: string } }).details?.reason === reason,
      );
      assert.deepEqual([await rows(host, '/levels'), await rows(host, '/movements')], before);
    });
  });
}

test('unloading the strategy plugin returns the hold to the default location', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 5);
    const loaded = await host.load(strategyDir('strategy-boom', bodies.boom));
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await assert.rejects(() => host.callHandler('inventory', 'reserve', reserveArgs('att-1', 2)));
    await host.unload('strategy-boom');
    const held = (await host.callHandler('inventory', 'reserve', reserveArgs('att-2', 2))) as {
      lines: Array<{ location_id: string }>;
    };
    assert.equal(held.lines[0]?.location_id, LOCATION);
  });
});

test('a strategy that leaves a line unserved hands it to the backorder rule or fails conflict', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 0, { allow_backorder: true });
    await stock(host, 'v2', 0);
    await host.load(strategyDir('strategy-unserved', bodies.unserved));
    const held = (await host.callHandler('inventory', 'reserve', reserveArgs('att-b', 1))) as {
      lines: Array<{ location_id: string; backorder: boolean }>;
    };
    assert.deepEqual([held.lines[0]?.location_id, held.lines[0]?.backorder], [LOCATION, true]);
    await assert.rejects(
      () =>
        host.callHandler('inventory', 'reserve', {
          attempt_id: 'att-c',
          lines: [{ variant_id: 'v2', quantity: 1 }],
          hold_seconds: 60,
        }),
      (error) => (error as { code?: string }).code === 'conflict',
    );
  });
});

test('two reserve calls racing with a strategy leave exactly one winner', async () => {
  await withHost(async (host) => {
    await place(host, 'overflow', 5);
    await stock(host, 'v1', 1, { location_id: 'overflow' });
    const loaded = await host.load(strategyDir('prefer-race', bodies.preferLast));
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    const outcomes = await Promise.allSettled([
      host.callHandler('inventory', 'reserve', {
        attempt_id: 'race-a',
        lines: [{ variant_id: 'v1', quantity: 1 }],
        hold_seconds: 60,
      }),
      host.callHandler('inventory', 'reserve', {
        attempt_id: 'race-b',
        lines: [{ variant_id: 'v1', quantity: 1 }],
        hold_seconds: 60,
      }),
    ]);
    const won = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    const lost = outcomes.filter((outcome) => outcome.status === 'rejected');
    assert.equal(won.length, 1);
    assert.equal(lost.length, 1);
    assert.equal((lost[0] as PromiseRejectedResult).reason.code, 'conflict');
    const levels = await levelsOf(host, 'v1');
    assert.equal(levels.find((row) => row.location_id === 'overflow')?.available, 0);
    const seen = (await host.callHandler('prefer-race', 'seen', {})) as { items: unknown[] };
    assert.ok(seen.items.length >= 2 && seen.items.length <= 6);
  });
});
