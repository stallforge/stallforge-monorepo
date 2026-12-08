import assert from 'node:assert/strict';
import test from 'node:test';
import { HostError } from '../../src/host/errors.mjs';
import { createGuardedFetch, RegistryFetchError } from '../../src/registry/guarded-fetch.mjs';

test('http addresses are refused as https_only before any request', async () => {
  let called = 0;
  const fetchBytes = createGuardedFetch({
    request: async () => {
      called += 1;
      return { status: 200, bytes: Buffer.alloc(0) };
    },
  });
  await assert.rejects(
    () => fetchBytes({ url: 'http://example.test/', maxBytes: 100, timeoutMs: 1000 }),
    (error) => {
      assert.equal(error instanceof RegistryFetchError, true);
      assert.equal(error.code, 'https_only');
      return true;
    },
  );
  assert.equal(called, 0);
});

test('credentials in the url are refused as https_only', async () => {
  let called = 0;
  const fetchBytes = createGuardedFetch({
    request: async () => {
      called += 1;
      return { status: 200, bytes: Buffer.alloc(0) };
    },
  });
  await assert.rejects(
    () => fetchBytes({ url: 'https://user:pw@example.test/', maxBytes: 100, timeoutMs: 1000 }),
    (error) => error.code === 'https_only',
  );
  assert.equal(called, 0);
});

for (const url of ['https://localhost/', 'https://127.0.0.1/', 'https://[::1]/']) {
  test(`${url} is refused as address_denied before any request`, async () => {
    let called = 0;
    const fetchBytes = createGuardedFetch({
      request: async () => {
        called += 1;
        return { status: 200, bytes: Buffer.alloc(0) };
      },
    });
    await assert.rejects(
      () => fetchBytes({ url, maxBytes: 100, timeoutMs: 1000 }),
      (error) => {
        assert.equal(error.code, 'address_denied');
        return true;
      },
    );
    assert.equal(called, 0);
  });
}

test('a name that resolves to a private address is refused before any request', async () => {
  let called = 0;
  const fetchBytes = createGuardedFetch({
    resolve: async () => [{ address: '10.0.0.5', family: 4 }],
    request: async () => {
      called += 1;
      return { status: 200, bytes: Buffer.alloc(0) };
    },
  });
  await assert.rejects(
    () => fetchBytes({ url: 'https://meta.example.test/', maxBytes: 100, timeoutMs: 1000 }),
    (error) => error.code === 'address_denied',
  );
  assert.equal(called, 0);
});

test('a name that resolves to the metadata address is refused before any request', async () => {
  let called = 0;
  const fetchBytes = createGuardedFetch({
    resolve: async () => [{ address: '169.254.169.254', family: 4 }],
    request: async () => {
      called += 1;
      return { status: 200, bytes: Buffer.alloc(0) };
    },
  });
  await assert.rejects(
    () => fetchBytes({ url: 'https://meta.example.test/', maxBytes: 100, timeoutMs: 1000 }),
    (error) => error.code === 'address_denied',
  );
  assert.equal(called, 0);
});

test('a 302 answer is refused as redirect', async () => {
  const fetchBytes = createGuardedFetch({
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    request: async () => ({ status: 302, bytes: Buffer.alloc(0), headers: {} }),
  });
  await assert.rejects(
    () => fetchBytes({ url: 'https://cdn.example.test/index.json', maxBytes: 100, timeoutMs: 1000 }),
    (error) => error.code === 'redirect',
  );
});

test('an oversized answer propagates too_large', async () => {
  const fetchBytes = createGuardedFetch({
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    request: async () => {
      throw new HostError('payload_too_large', 'the response body is too large');
    },
  });
  await assert.rejects(
    () => fetchBytes({ url: 'https://cdn.example.test/index.json', maxBytes: 100, timeoutMs: 1000 }),
    (error) => error.code === 'too_large',
  );
});

test('a timeout propagates timeout', async () => {
  const fetchBytes = createGuardedFetch({
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    request: async () => {
      throw new HostError('network_timeout', 'no answer');
    },
  });
  await assert.rejects(
    () => fetchBytes({ url: 'https://cdn.example.test/index.json', maxBytes: 100, timeoutMs: 1000 }),
    (error) => error.code === 'timeout',
  );
});

test('the request goes to the first checked address', async () => {
  /** @type {any} */
  let seen = null;
  const fetchBytes = createGuardedFetch({
    resolve: async () => [
      { address: '8.8.8.8', family: 4 },
      { address: '1.1.1.1', family: 4 },
    ],
    request: async (args) => {
      seen = args;
      return { status: 200, bytes: Buffer.from('ok'), headers: {} };
    },
  });
  const answer = await fetchBytes({ url: 'https://cdn.example.test/index.json', maxBytes: 100, timeoutMs: 1000 });
  assert.equal(answer.status, 200);
  assert.equal(seen.address, '8.8.8.8');
  assert.equal(seen.family, 4);
});

test('an injected proxy hook receives the checked target and its address is used', async () => {
  /** @type {any} */
  let seen = null;
  const fetchBytes = createGuardedFetch({
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    proxy: async ({ address }) => {
      assert.equal(address.address, '8.8.8.8');
      return { address: '1.1.1.1', family: 4 };
    },
    request: async (args) => {
      seen = args;
      return { status: 200, bytes: Buffer.from('ok'), headers: {} };
    },
  });
  await fetchBytes({ url: 'https://cdn.example.test/index.json', maxBytes: 100, timeoutMs: 1000 });
  assert.equal(seen.address, '1.1.1.1');
});
