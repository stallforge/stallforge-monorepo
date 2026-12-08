import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, createApi } from '../src/lib/api.ts';

test('createApi sends a bearer header and applies the base prefix', async () => {
  /** @type {RequestInit | undefined} */
  let seen: RequestInit | undefined;
  let seenUrl = '';
  const api = createApi({
    apiBase: 'https://api.example.test',
    getToken: () => 'tok-abc',
    fetchImpl: async (input, init) => {
      seenUrl = String(input);
      seen = init;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  const body = await api.get<{ ok: boolean }>('/api/auth/session');
  assert.equal(body.ok, true);
  assert.equal(seenUrl, 'https://api.example.test/api/auth/session');
  const headers = new Headers(seen?.headers);
  assert.equal(headers.get('authorization'), 'Bearer tok-abc');
  assert.equal(seen?.credentials, 'omit');
});

test('createApi maps an error body to ApiError', async () => {
  const api = createApi({
    apiBase: '',
    getToken: () => null,
    fetchImpl: async () =>
      new Response(JSON.stringify({ error: { code: 'bad_input', message: 'No.' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
  });
  await assert.rejects(
    () => api.post('/api/auth/sign-in', {}),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 400);
      assert.equal(error.code, 'bad_input');
      assert.equal(error.message, 'No.');
      return true;
    },
  );
});

test('createApi never reads cookies and never logs the token', async () => {
  const logs: unknown[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args);
  };
  try {
    const api = createApi({
      apiBase: '',
      getToken: () => 'secret-token-value',
      fetchImpl: async (_input, init) => {
        assert.equal(init?.credentials, 'omit');
        assert.equal(new Headers(init?.headers).get('cookie'), null);
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    await api.get('/api/auth/session');
    assert.equal(logs.length, 0);
  } finally {
    console.log = original;
  }
});

test('createApi sends an idempotency-key on POST when provided', async () => {
  let seen: Headers | null = null;
  const api = createApi({
    apiBase: '',
    getToken: () => null,
    fetchImpl: async (_input, init) => {
      seen = new Headers(init?.headers);
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  await api.post('/api/x', { a: 1 }, { idempotencyKey: 'idem-1' });
  assert.equal(seen?.get('idempotency-key'), 'idem-1');
});
