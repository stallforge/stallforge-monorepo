import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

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
  extras: { manage_inventory?: boolean; allow_backorder?: boolean } = {},
) {
  const answer = await host.callRoute('inventory', {
    method: 'PUT',
    path: '/levels',
    params: {},
    query: {},
    headers: {},
    body: {
      variant_id: variantId,
      location_id: LOCATION,
      available,
      manage_inventory: extras.manage_inventory ?? true,
      allow_backorder: extras.allow_backorder ?? false,
    },
  });
  assert.ok(answer.status === 200 || answer.status === 201, JSON.stringify(answer.body));
}

async function availableOf(host: Host, variantId: string): Promise<number> {
  const answer = await host.callRoute('inventory', {
    method: 'GET',
    path: '/levels',
    params: {},
    query: { variant_id: variantId },
    headers: {},
    body: null,
  });
  assert.equal(answer.status, 200);
  const items = (answer.body as { items: Array<{ available: number }> }).items;
  return items.reduce((sum, item) => sum + item.available, 0);
}

test('reserve holds stock with one guarded adjust per line; a short line changes nothing', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 5);
    await stock(host, 'v2', 1);

    await assert.rejects(
      () =>
        host.callHandler('inventory', 'reserve', {
          attempt_id: 'a-short',
          lines: [
            { variant_id: 'v1', quantity: 2 },
            { variant_id: 'v2', quantity: 2 },
          ],
          hold_seconds: 60,
        }),
      (error: { code?: string; details?: { variant_id?: string } }) =>
        error.code === 'conflict' && error.details?.variant_id === 'v2',
    );

    assert.equal(await availableOf(host, 'v1'), 5);
    assert.equal(await availableOf(host, 'v2'), 1);
  });
});

test('reserve succeeds, release restores held quantities, commit leaves available alone', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 5);
    const held = (await host.callHandler('inventory', 'reserve', {
      attempt_id: 'a1',
      lines: [{ variant_id: 'v1', quantity: 2 }],
      hold_seconds: 60,
      now: '2026-06-15T12:00:00.000Z',
    })) as { state: string; expires_at: string; lines: Array<{ variant_id: string; quantity: number }> };
    assert.equal(held.state, 'held');
    assert.equal(held.expires_at, '2026-06-15T12:01:00.000Z');
    assert.equal(held.lines[0].quantity, 2);
    assert.equal(await availableOf(host, 'v1'), 3);

    const released = (await host.callHandler('inventory', 'release', { attempt_id: 'a1' })) as {
      state: string;
      lines: Array<{ variant_id: string; quantity: number }>;
    };
    assert.equal(released.state, 'released');
    assert.equal(released.lines[0].quantity, 2);
    assert.equal(await availableOf(host, 'v1'), 5);

    await stock(host, 'v1', 5);
    await host.callHandler('inventory', 'reserve', {
      attempt_id: 'a2',
      lines: [{ variant_id: 'v1', quantity: 2 }],
      hold_seconds: 30,
    });
    const committed = (await host.callHandler('inventory', 'commit', { attempt_id: 'a2' })) as { state: string };
    assert.equal(committed.state, 'committed');
    assert.equal(await availableOf(host, 'v1'), 3);
  });
});

test('two reserve calls racing for the last unit leave exactly one winner', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 1);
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
    assert.equal(await availableOf(host, 'v1'), 0);
  });
});

test('variants with manage_inventory false are skipped by reserve', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 0, { manage_inventory: false });
    const held = (await host.callHandler('inventory', 'reserve', {
      attempt_id: 'skip-1',
      lines: [{ variant_id: 'v1', quantity: 9 }],
      hold_seconds: 60,
    })) as { state: string; lines: unknown[] };
    assert.equal(held.state, 'held');
    assert.equal(held.lines.length, 0);
    assert.equal(await availableOf(host, 'v1'), 0);
  });
});

const NOW = '2030-01-01T00:00:00.000Z';
const plus = (iso: string, seconds: number) => new Date(Date.parse(iso) + seconds * 1000).toISOString();

test('extend_hold lengthens held reservations for pending payments', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 5);
    await stock(host, 'v2', 5);
    await host.callHandler('inventory', 'reserve', {
      attempt_id: 'a-pending',
      lines: [
        { variant_id: 'v1', quantity: 1 },
        { variant_id: 'v2', quantity: 1 },
      ],
      hold_seconds: 60,
      now: NOW,
    });

    const first = (await host.callHandler('inventory', 'extendHold', {
      attempt_id: 'a-pending',
      kind: 'pending',
      now: NOW,
    })) as { extended: number; expires_at: string };
    assert.equal(first.extended, 2);
    assert.equal(first.expires_at, plus(NOW, 259200));

    const second = (await host.callHandler('inventory', 'extendHold', {
      attempt_id: 'a-pending',
      kind: 'pending',
      now: plus(NOW, 3600),
    })) as { extended: number; expires_at: string };
    assert.equal(second.extended, 0);
    assert.equal(second.expires_at, first.expires_at);
  });
});

test('extend_hold uses the pending hold setting and never shortens', async () => {
  await withHost(async (host) => {
    await host.setSetting('inventory', 'hold_pending_seconds', 7200);
    await stock(host, 'v1', 5);
    await host.callHandler('inventory', 'reserve', {
      attempt_id: 'a-setting',
      lines: [{ variant_id: 'v1', quantity: 1 }],
      hold_seconds: 60,
      now: NOW,
    });
    const bySetting = (await host.callHandler('inventory', 'extendHold', {
      attempt_id: 'a-setting',
      kind: 'pending',
      now: NOW,
    })) as { expires_at: string };
    assert.equal(bySetting.expires_at, plus(NOW, 7200));

    await stock(host, 'v2', 5);
    const longExpiry = plus(NOW, 999999);
    await host.callHandler('inventory', 'reserve', {
      attempt_id: 'a-long',
      lines: [{ variant_id: 'v2', quantity: 1 }],
      hold_seconds: 999999,
      now: NOW,
    });
    const kept = (await host.callHandler('inventory', 'extendHold', {
      attempt_id: 'a-long',
      kind: 'pending',
      now: NOW,
    })) as { extended: number; expires_at: string };
    assert.equal(kept.extended, 0);
    assert.equal(kept.expires_at, longExpiry);
  });
});

test('extend_hold leaves committed and released rows alone; unknown attempts are not_found', async () => {
  await withHost(async (host) => {
    await stock(host, 'v1', 10);
    await host.callHandler('inventory', 'reserve', {
      attempt_id: 'a-commit',
      lines: [{ variant_id: 'v1', quantity: 1 }],
      hold_seconds: 60,
      now: NOW,
    });
    await host.callHandler('inventory', 'commit', { attempt_id: 'a-commit' });
    const afterCommit = (await host.callHandler('inventory', 'extendHold', {
      attempt_id: 'a-commit',
      kind: 'pending',
      now: NOW,
    })) as { extended: number };
    assert.equal(afterCommit.extended, 0);

    await host.callHandler('inventory', 'reserve', {
      attempt_id: 'a-release',
      lines: [{ variant_id: 'v1', quantity: 1 }],
      hold_seconds: 60,
      now: NOW,
    });
    await host.callHandler('inventory', 'release', { attempt_id: 'a-release' });
    const afterRelease = (await host.callHandler('inventory', 'extendHold', {
      attempt_id: 'a-release',
      kind: 'pending',
      now: NOW,
    })) as { extended: number };
    assert.equal(afterRelease.extended, 0);

    await assert.rejects(
      () => host.callHandler('inventory', 'extendHold', { attempt_id: 'missing', kind: 'pending', now: NOW }),
      (error: { code?: string }) => error.code === 'not_found',
    );
    await assert.rejects(
      () => host.callHandler('inventory', 'extendHold', { attempt_id: 'a1', kind: 'forever', now: NOW }),
      (error: { code?: string }) => error.code === 'bad_input',
    );
  });
});
