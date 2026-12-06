import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { hashToken } from '../../src/crypto/tokens.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { newKey, resolveStore } from '../../src/tenancy/store-resolve.mjs';

async function open(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-resolve-'));
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const [tenant, name] of [
    ['t1', 'One'],
    ['t2', 'Two'],
  ]) {
    await store.run('INSERT INTO tenants (id, name, status, created_at) VALUES (?, ?, ?, ?)', [
      tenant,
      name,
      'active',
      '2026-01-01T00:00:00.000Z',
    ]);
  }
  const addStore = (id, tenant, status = 'active') =>
    store.run('INSERT INTO stores (id, tenant_id, name, status, created_at) VALUES (?, ?, ?, ?, ?)', [
      id,
      tenant,
      id,
      status,
      '2026-01-01T00:00:00.000Z',
    ]);
  await addStore('s1', 't1');
  await addStore('s2', 't2');
  await addStore('sx', 't1', 'suspended');
  const addKey = async ({ tenant, storeId, status = 'active', origins = [], routes = [] }) => {
    const { key, hash, prefix } = newKey();
    await store.run(
      'INSERT INTO publishable_keys (id, for_tenant, for_store, key_hash, key_prefix, allowed_origins, allowed_routes, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        `k-${prefix}`,
        tenant,
        storeId,
        hash,
        prefix,
        JSON.stringify(origins),
        JSON.stringify(routes),
        status,
        '2026-01-01T00:00:00.000Z',
      ],
    );
    return key;
  };
  const addHost = (host, tenant, storeId) =>
    store.run('INSERT INTO store_hosts (host, for_tenant, for_store, created_at) VALUES (?, ?, ?, ?)', [
      host,
      tenant,
      storeId,
      '2026-01-01T00:00:00.000Z',
    ]);
  return { store, addKey, addHost };
}

test('a generated key has the pk_ prefix, 32 random bytes and is stored only as a hash', () => {
  const { key, hash, prefix } = newKey();
  assert.match(key, /^pk_[A-Za-z0-9_-]{43}$/);
  assert.equal(hash, hashToken(key));
  assert.ok(key.startsWith(prefix));
  assert.equal(prefix.length, 8);
  assert.notEqual(newKey().key, key);
});

test('the key resolves its own store and carries its origin and route lists', async (t) => {
  const { store, addKey } = await open(t);
  const key = await addKey({
    tenant: 't1',
    storeId: 's1',
    origins: ['https://shop.example'],
    routes: ['catalog:list'],
  });
  const found = await resolveStore(store, { key, host: 'unrelated.example' });
  assert.equal(found.via, 'key');
  assert.deepEqual([found.tenant, found.store], ['t1', 's1']);
  assert.deepEqual(found.allowedOrigins, ['https://shop.example']);
  assert.deepEqual(found.allowedRoutes, ['catalog:list']);
  assert.equal(JSON.stringify(found).includes(key), false);
});

test('the key wins over a host that maps to another store', async (t) => {
  const { store, addKey, addHost } = await open(t);
  await addHost('two.example', 't2', 's2');
  const key = await addKey({ tenant: 't1', storeId: 's1' });
  const found = await resolveStore(store, { key, host: 'two.example' });
  assert.deepEqual([found.tenant, found.store, found.via], ['t1', 's1', 'key']);
});

test('without a key the host map decides, lower-cased', async (t) => {
  const { store, addHost } = await open(t);
  await addHost('two.example', 't2', 's2');
  const found = await resolveStore(store, { key: undefined, host: 'Two.Example' });
  assert.deepEqual([found.tenant, found.store, found.via], ['t2', 's2', 'host']);
  assert.equal(await resolveStore(store, { host: 'unknown.example' }), null);
});

test('a revoked key with a known host does not resolve and does not fall back to the host', async (t) => {
  const { store, addKey, addHost } = await open(t);
  await addHost('one.example', 't1', 's1');
  const key = await addKey({ tenant: 't1', storeId: 's1', status: 'revoked' });
  assert.equal(await resolveStore(store, { key, host: 'one.example' }), null);
});

test('an unknown, malformed or empty key never falls back to the host', async (t) => {
  const { store, addHost } = await open(t);
  await addHost('one.example', 't1', 's1');
  for (const key of [newKey().key, 'pk_short', 'not-a-key', '', ' ', `pk_${'A'.repeat(200)}`]) {
    assert.equal(await resolveStore(store, { key, host: 'one.example' }), null, JSON.stringify(key));
  }
});

test('neither a key nor a host gives null', async (t) => {
  const { store } = await open(t);
  assert.equal(await resolveStore(store, {}), null);
  assert.equal(await resolveStore(store, { key: null, host: null }), null);
  assert.equal(await resolveStore(store, { host: '' }), null);
});

test('a suspended store does not resolve by key or by host', async (t) => {
  const { store, addKey, addHost } = await open(t);
  const key = await addKey({ tenant: 't1', storeId: 'sx' });
  await addHost('suspended.example', 't1', 'sx');
  assert.equal(await resolveStore(store, { key }), null);
  assert.equal(await resolveStore(store, { host: 'suspended.example' }), null);
});

test('a host with a slash, an at sign, a space or an oversize name is not looked up', async (t) => {
  const { store } = await open(t);
  for (const host of ['a/b', 'a@b', 'a b', 'x'.repeat(300)]) assert.equal(await resolveStore(store, { host }), null);
});

test('no publishable_keys row stores a raw key', async (t) => {
  const { store, addKey } = await open(t);
  const key = await addKey({ tenant: 't1', storeId: 's1' });
  const rows = await store.all('SELECT key_hash, key_prefix FROM publishable_keys');
  assert.equal(rows.length, 1);
  assert.match(rows[0].key_hash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(rows[0].key_hash.includes(key), false);
  assert.equal(JSON.stringify(rows).includes(key), false);
});
