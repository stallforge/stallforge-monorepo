import assert from 'node:assert/strict';
import test from 'node:test';
import { createKernelGuard, DATABASE_CALL_DEFAULT_MS } from '../../src/guard/index.mjs';
import { timeoutAfter } from '../../src/loader/instance.mjs';

test('DATABASE_CALL_DEFAULT_MS is thirty seconds', () => {
  assert.equal(DATABASE_CALL_DEFAULT_MS, 30_000);
});

test('exempt database plugin failures do not open the breaker', async () => {
  const opened = [];
  const guard = createKernelGuard({
    limits: { timeoutMs: 200, blockMs: 50 },
    loop: false,
    onOpen: (plugin, reason) => opened.push({ plugin, reason }),
    exempt: (name) => name === 'database-postgres',
  });
  for (let i = 0; i < 5; i += 1) {
    await assert.rejects(() =>
      guard.run('database-postgres', 'fail', async () => {
        throw Object.assign(new Error('boom'), { code: 'unavailable' });
      }),
    );
  }
  assert.equal(guard.isOpen('database-postgres'), false);
  assert.equal(opened.length, 0);
});

test('non-exempt plugins still trip the breaker', async () => {
  const opened = [];
  const guard = createKernelGuard({
    limits: { timeoutMs: 50, blockMs: 20 },
    loop: false,
    onOpen: (plugin, reason) => opened.push({ plugin, reason }),
    exempt: () => false,
  });
  for (let i = 0; i < 5; i += 1) {
    await guard
      .run('other', 'fail', async () => {
        throw new Error('boom');
      })
      .catch(() => {});
  }
  assert.equal(guard.isOpen('other'), true);
  assert.equal(opened.length >= 1, true);
});

test('exempt call timeout helper rejects near the budget', async () => {
  const started = Date.now();
  await assert.rejects(
    () =>
      timeoutAfter(500, new Promise((resolve) => setTimeout(resolve, 2_000)), () =>
        Object.assign(new Error('handler slow did not answer within 500 ms'), {
          code: 'unavailable',
          details: { reason: 'timeout' },
        }),
      ),
    (error) => error.code === 'unavailable',
  );
  assert.ok(Date.now() - started < 1_500);
});
