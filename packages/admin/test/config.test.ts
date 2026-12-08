import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../src/lib/config.ts';

function fakeFetch(body: unknown, status = 200): typeof fetch {
  return async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }) as unknown as Response;
}

test('loadConfig accepts a same-origin config', async () => {
  // @ts-expect-error test polyfill for location
  globalThis.location = { href: 'http://127.0.0.1:3000/admin/' };
  const config = await loadConfig(fakeFetch({ api_base: '', same_origin: true }));
  assert.deepEqual(config, { api_base: '', same_origin: true });
});

test('loadConfig accepts https api_base', async () => {
  // @ts-expect-error test polyfill for location
  globalThis.location = { href: 'http://127.0.0.1:3000/admin/' };
  const config = await loadConfig(fakeFetch({ api_base: 'https://api.example.test', same_origin: false }));
  assert.equal(config.api_base, 'https://api.example.test');
});

test('loadConfig refuses a missing key', async () => {
  // @ts-expect-error test polyfill for location
  globalThis.location = { href: 'http://127.0.0.1:3000/admin/' };
  await assert.rejects(() => loadConfig(fakeFetch({ api_base: '' })), /missing|same_origin/i);
});

test('loadConfig refuses javascript api_base', async () => {
  // @ts-expect-error test polyfill for location
  globalThis.location = { href: 'http://127.0.0.1:3000/admin/' };
  await assert.rejects(
    () => loadConfig(fakeFetch({ api_base: 'javascript:alert(1)', same_origin: false })),
    /not allowed/i,
  );
});

test('loadConfig refuses a foreign http api_base', async () => {
  // @ts-expect-error test polyfill for location
  globalThis.location = { href: 'http://127.0.0.1:3000/admin/' };
  await assert.rejects(
    () => loadConfig(fakeFetch({ api_base: 'http://evil.example', same_origin: false })),
    /not allowed/i,
  );
});
