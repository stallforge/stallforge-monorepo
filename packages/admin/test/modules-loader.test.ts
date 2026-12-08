import assert from 'node:assert/strict';
import test from 'node:test';
import { loadModule, moduleUrl, startModule } from '../src/modules/loader.ts';

const API = 'https://api.example.test';
const HASH = 'a'.repeat(64);
const input = {
  apiBase: API,
  plugin: 'hello-plugin',
  hash: HASH,
  url: `${API}/api/admin/modules/hello-plugin/${HASH}`,
};
const good = { default: { mount: () => ({ unmount() {} }) } };

test('the address is built from the api base, the plugin and the hash only', () => {
  assert.equal(moduleUrl(`${API}/`, 'hello-plugin', HASH), input.url);
  assert.equal(moduleUrl(API, 'Hello', HASH), null);
  assert.equal(moduleUrl(API, 'hello-plugin', 'z'), null);
});
test('a url that is not the built one is blocked before any import', async () => {
  let imported = false;
  const result = await loadModule({ ...input, url: 'https://evil.test/x.mjs' }, async () => {
    imported = true;
    return good;
  });
  assert.deepEqual(result, { ok: false, error: 'blocked' });
  assert.equal(imported, false);
});
test('a module that never loads times out', async () =>
  assert.deepEqual(await loadModule(input, () => new Promise(() => undefined), 10), {
    ok: false,
    error: 'timeout',
  }));
test('an import failure is a network error and a syntax error is a shape error', async () => {
  assert.deepEqual(
    await loadModule(input, async () => {
      throw new TypeError('Failed to fetch dynamically imported module');
    }),
    { ok: false, error: 'network' },
  );
  assert.deepEqual(
    await loadModule(input, async () => {
      throw new SyntaxError('Unexpected token');
    }),
    { ok: false, error: 'shape' },
  );
});
test('a default export without mount is a shape error', async () => {
  for (const value of [{}, { default: null }, { default: {} }, { default: { mount: 1 } }]) {
    assert.deepEqual(await loadModule(input, async () => value), { ok: false, error: 'shape' });
  }
});
test('a good module loads', async () => assert.equal((await loadModule(input, async () => good)).ok, true));

const loaded = (mount: (c: unknown, h: unknown) => unknown) => ({ default: { mount } });
test('a module that throws in mount leaves nothing mounted', async () => {
  assert.deepEqual(
    await startModule(
      loaded(() => {
        throw new Error('boom');
      }),
      {},
      {},
    ),
    { state: 'failed', reason: 'throw' },
  );
});
test('a module whose mount never returns fails with a timeout', async () => {
  assert.deepEqual(
    await startModule(
      loaded(() => new Promise(() => undefined)),
      {},
      {},
      10,
    ),
    {
      state: 'failed',
      reason: 'timeout',
    },
  );
});
test('a module that returns something other than nothing or unmount is a shape failure', async () => {
  assert.deepEqual(
    await startModule(
      loaded(() => 42),
      {},
      {},
    ),
    { state: 'failed', reason: 'shape' },
  );
});
test('a module that returns nothing mounts and unmount is a safe no-op', async () => {
  const running = await startModule(
    loaded(() => undefined),
    {},
    {},
  );
  assert.equal(running.state, 'mounted');
  if (running.state === 'mounted') {
    running.unmount();
    running.unmount();
  }
});
test('unmount runs once even when it throws, and a second call does nothing', async () => {
  let calls = 0;
  const running = await startModule(
    loaded(() => ({
      unmount() {
        calls++;
        throw new Error('late');
      },
    })),
    {},
    {},
  );
  if (running.state !== 'mounted') assert.fail('expected mounted');
  running.unmount();
  running.unmount();
  assert.equal(calls, 1);
});
test('an async unmount that rejects does not escape', async () => {
  const running = await startModule(
    loaded(() => ({
      unmount: async () => {
        throw new Error('async late');
      },
    })),
    {},
    {},
  );
  if (running.state !== 'mounted') assert.fail('expected mounted');
  running.unmount();
  await new Promise((resolve) => setTimeout(resolve, 5));
});
test('two modules on two routes receive their own containers and never share state', async () => {
  const seen: unknown[] = [];
  const a = { name: 'a' };
  const b = { name: 'b' };
  await startModule(
    loaded((c) => {
      seen.push(c);
    }),
    a,
    {},
  );
  await startModule(
    loaded((c) => {
      seen.push(c);
    }),
    b,
    {},
  );
  assert.deepEqual(seen, [a, b]);
  assert.notEqual(seen[0], seen[1]);
});
