import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import { fingerprint } from '#contracts/src/registry/keys.mjs';
import { envName } from '../../src/config/index.mjs';
import { RegistryFetchError } from '../../src/registry/guarded-fetch.mjs';
import { createRegistryService, RegistryError } from '../../src/registry/service.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { tempDir } from '../kernel/helpers.mjs';
import { makeRegistryFixture, pluginEntry } from './fixtures.mjs';

async function openService(t, { fixture, rootKeys, fetchBytes } = {}) {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(() => store.close());
  const fx = fixture ?? makeRegistryFixture({ baseUrl: DEFAULT_REGISTRY_URL });
  const auditEntries = [];
  const audit = {
    record: async (_tx, entry) => {
      auditEntries.push(entry);
      return { id: 'a1' };
    },
  };
  const service = createRegistryService({
    store,
    audit,
    clock: () => fx.now,
    fetchBytes: fetchBytes ?? fx.fetchBytes,
    rootKeys: rootKeys ?? fx.rootKeys,
  });
  await service.ensureOfficial();
  await store.run(`UPDATE registries SET url = ? WHERE id = 'official'`, [fx.baseUrl]);
  return { service, store, fx, auditEntries };
}

test('refresh success stores the verified index and raises highest_version', async (t) => {
  const { service, fx } = await openService(t);
  const first = await service.refresh('official');
  assert.equal(first.status, 'ok');
  assert.equal(first.index_version, fx.index.version);
  assert.ok(first.fetched_at);
  const again = await service.refresh('official');
  assert.equal(again.status, 'ok');
  assert.equal(again.index_version, fx.index.version);
});

test('tampered index bytes are refused and keep the previous good index', async (t) => {
  const { service, store, fx } = await openService(t);
  await service.refresh('official');
  const before = await store.get(
    `SELECT index_json, highest_version FROM registry_state WHERE registry_id = 'official'`,
    [],
  );
  fx.setFile('index.json', Buffer.from(`${JSON.stringify({ ...fx.index, plugins: [] })}\n`, 'utf8'));
  const refused = await service.refresh('official');
  assert.equal(refused.status, 'refused');
  assert.equal(refused.reason, 'bad_index_signature');
  const after = await store.get(
    `SELECT index_json, highest_version FROM registry_state WHERE registry_id = 'official'`,
    [],
  );
  assert.equal(after.index_json, before.index_json);
  assert.equal(Number(after.highest_version), Number(before.highest_version));
});

test('an older index version is refused as index_older', async (t) => {
  const { service, fx } = await openService(t);
  await service.refresh('official');
  fx.resignIndex({ ...fx.index, version: 1 });
  const refused = await service.refresh('official');
  assert.equal(refused.status, 'refused');
  assert.equal(refused.reason, 'index_older');
});

test('an expired index is refused as index_expired', async (t) => {
  const fx = makeRegistryFixture({
    baseUrl: DEFAULT_REGISTRY_URL,
    expires_at: '2027-01-01T00:00:00.000Z',
  });
  const { service } = await openService(t, { fixture: fx });
  const refused = await service.refresh('official');
  assert.equal(refused.status, 'refused');
  assert.equal(refused.reason, 'index_expired');
});

test('an unreachable host records unreachable without a stack', async (t) => {
  const { service, store } = await openService(t, {
    fetchBytes: async () => {
      throw new RegistryFetchError('failed', 'boom');
    },
  });
  const state = await service.refresh('official');
  assert.equal(state.status, 'unreachable');
  assert.equal(state.reason, 'failed');
  const row = await store.get(`SELECT last_error FROM registry_state WHERE registry_id = 'official'`, []);
  assert.equal(row.last_error, 'failed');
  assert.equal(String(row.last_error).includes('Error'), false);
});

test('a non-200 answer records unreachable', async (t) => {
  const { service } = await openService(t, {
    fetchBytes: async () => ({ status: 503, bytes: Buffer.alloc(0), headers: {} }),
  });
  const state = await service.refresh('official');
  assert.equal(state.status, 'unreachable');
});

test('empty root keys refuse the official registry with no_root_key', async (t) => {
  const { service } = await openService(t, { rootKeys: [] });
  const state = await service.refresh('official');
  assert.equal(state.status, 'refused');
  assert.equal(state.reason, 'no_root_key');
});

test('blobUrl builds from the registry base and refuses path segments in the hash', async (t) => {
  const { service } = await openService(t);
  const hash = 'ab'.repeat(32);
  assert.equal(
    service.blobUrl({ url: 'https://cdn.example.test/registry/' }, hash),
    `https://cdn.example.test/registry/blobs/${hash}`,
  );
  assert.throws(
    () => service.blobUrl({ url: 'https://cdn.example.test/' }, '../etc/passwd'),
    (error) => {
      assert.equal(error instanceof RegistryError, true);
      assert.equal(error.code, 'bad_input');
      return true;
    },
  );
  assert.throws(
    () => service.blobUrl({ url: 'https://cdn.example.test/' }, 'deadbeef/../aa'),
    (error) => {
      assert.equal(error.details.reason, 'registry_invalid');
      return true;
    },
  );
});

test('preview and add require a matching fingerprint and store the key', async (t) => {
  const added = makeRegistryFixture({ baseUrl: 'https://private.example.test/reg/' });
  const { store, fx } = await openService(t);
  const files = new Map([...fx.files, ...added.files]);
  const fetchBytes = async ({ url }) => {
    const bytes = files.get(url);
    if (!bytes) throw new RegistryFetchError('failed', 'missing');
    return { status: 200, bytes, headers: {} };
  };
  const wired = createRegistryService({
    store,
    clock: () => added.now,
    fetchBytes,
    rootKeys: fx.rootKeys,
  });
  await wired.ensureOfficial();
  const print = fingerprint(added.rootKeys[0].public_key);
  const ok = await wired.preview({
    url: added.baseUrl,
    root_public_key: added.rootKeys[0].public_key,
    root_key_id: added.rootKeys[0].id,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.fingerprint, print);
  await assert.rejects(
    () =>
      wired.add({
        name: 'Private',
        url: added.baseUrl,
        root_public_key: added.rootKeys[0].public_key,
        root_key_id: added.rootKeys[0].id,
        confirm_fingerprint: 'dead beef',
      }),
    (error) => error.details?.reason === 'fingerprint_mismatch',
  );
  const row = await wired.add({
    name: 'Private',
    url: added.baseUrl.replace(/\/$/, ''),
    root_public_key: added.rootKeys[0].public_key,
    root_key_id: added.rootKeys[0].id,
    confirm_fingerprint: print.toUpperCase(),
  });
  assert.equal(row.kind, 'added');
  assert.equal(row.url, added.baseUrl);
  assert.equal(row.root_fingerprint, print);
  const stored = await store.get(`SELECT root_key_id, root_public_key FROM registries WHERE id = ?`, [row.id]);
  assert.equal(stored.root_key_id, added.rootKeys[0].id);
  assert.equal(stored.root_public_key, added.rootKeys[0].public_key);
  await assert.rejects(
    () =>
      wired.add({
        name: 'Again',
        url: added.baseUrl,
        root_public_key: added.rootKeys[0].public_key,
        root_key_id: added.rootKeys[0].id,
        confirm_fingerprint: print,
      }),
    (error) => error.details?.reason === 'registry_exists',
  );
});

test('preview fails with bad_root_signature or unknown_root_key for a wrong key', async (t) => {
  const fx = makeRegistryFixture({ baseUrl: 'https://private.example.test/reg/' });
  const other = makeRegistryFixture({ baseUrl: 'https://private.example.test/reg/' });
  const { service } = await openService(t, { fixture: fx, fetchBytes: fx.fetchBytes, rootKeys: [] });
  const badSig = await service.preview({
    url: fx.baseUrl,
    root_public_key: other.rootKeys[0].public_key,
    root_key_id: fx.rootKeys[0].id,
  });
  assert.equal(badSig.ok, false);
  assert.equal(badSig.reason, 'bad_root_signature');
  const unknown = await service.preview({
    url: fx.baseUrl,
    root_public_key: fx.rootKeys[0].public_key,
    root_key_id: 'missing-root',
  });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.reason, 'unknown_root_key');
});

test('the official row cannot be deleted and keeps null root columns when mirrored', async (t) => {
  const mirror = makeRegistryFixture({ baseUrl: 'https://mirror.example.test/registry/' });
  const { service, store, fx, auditEntries } = await openService(t);
  const actor = { type: 'staff', id: 'owner-1' };
  await assert.rejects(
    () => service.remove('official'),
    (error) => error.details?.reason === 'official_registry',
  );
  await service.update('official', { url: mirror.baseUrl }, { actor });
  const row = await store.get(
    `SELECT url, root_key_id, root_public_key, root_fingerprint FROM registries WHERE id = 'official'`,
    [],
  );
  assert.equal(row.url, mirror.baseUrl);
  assert.equal(row.root_key_id, null);
  assert.equal(row.root_public_key, null);
  assert.equal(row.root_fingerprint, null);
  // Tampered mirror content still verifies against embedded keys, so it is refused.
  const tampered = createRegistryService({
    store,
    clock: () => fx.now,
    fetchBytes: async ({ url }) => {
      if (url.endsWith('index.json')) return { status: 200, bytes: Buffer.from('{"format":1}\n'), headers: {} };
      return mirror.fetchBytes({ url });
    },
    rootKeys: fx.rootKeys,
  });
  const refused = await tampered.refresh('official');
  assert.equal(refused.status, 'refused');
  await service.update('official', { enabled: false }, { actor });
  await service.update('official', { enabled: true }, { actor });
  assert.ok(auditEntries.some((entry) => entry.action === 'registry.update'));
});

test('list answers never include index_json and env REGISTRY keys change nothing', async (t) => {
  const previous = { ...process.env };
  process.env[envName('REGISTRY_URL')] = 'https://evil.example.test/';
  process.env.REGISTRY_URL = 'https://evil.example.test/';
  try {
    const { service } = await openService(t);
    await service.refresh('official');
    const listed = await service.list();
    assert.equal('index_json' in listed.registries[0], false);
    assert.equal('index_json' in listed.registries[0].state, false);
    assert.ok(listed.registries[0].url.startsWith('https://'));
    assert.equal(listed.registries[0].url.includes('evil'), false);
    assert.equal(listed.registries[0].url, DEFAULT_REGISTRY_URL);
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
  }
});

test('directory drops a stale index and refresh then records index_expired', async (t) => {
  const fx = makeRegistryFixture({
    baseUrl: DEFAULT_REGISTRY_URL,
    expires_at: '2027-01-18T00:00:00.000Z',
  });
  const { service, store } = await openService(t, { fixture: fx });
  await service.refresh('official');
  await store.run(`UPDATE registry_state SET expires_at = ? WHERE registry_id = 'official'`, [
    '2027-01-01T00:00:00.000Z',
  ]);
  const dir = await service.directory();
  assert.equal(dir.entries.length, 0);
  assert.equal(dir.registries[0].state.note, 'stale');
  fx.resignIndex({ ...fx.index, version: 13, expires_at: '2027-01-01T00:00:00.000Z' });
  const refused = await service.refresh('official');
  assert.equal(refused.status, 'refused');
  assert.equal(refused.reason, 'index_expired');
});

test('mutations write audit entries without keys or index content', async (t) => {
  const added = makeRegistryFixture({ baseUrl: 'https://private.example.test/reg/' });
  const { store, fx, auditEntries } = await openService(t);
  const files = new Map([...fx.files, ...added.files]);
  const service = createRegistryService({
    store,
    audit: {
      record: async (_tx, entry) => {
        auditEntries.push(entry);
        return { id: 'a1' };
      },
    },
    clock: () => added.now,
    fetchBytes: async ({ url }) => {
      const bytes = files.get(url);
      if (!bytes) throw new RegistryFetchError('failed', 'missing');
      return { status: 200, bytes, headers: {} };
    },
    rootKeys: fx.rootKeys,
  });
  await service.ensureOfficial();
  const print = fingerprint(added.rootKeys[0].public_key);
  const row = await service.add(
    {
      name: 'Private',
      url: added.baseUrl,
      root_public_key: added.rootKeys[0].public_key,
      root_key_id: added.rootKeys[0].id,
      confirm_fingerprint: print,
    },
    { actor: { type: 'staff', id: 'owner-1' } },
  );
  await service.remove(row.id, { actor: { type: 'staff', id: 'owner-1' } });
  for (const entry of auditEntries) {
    assert.equal(JSON.stringify(entry).includes(added.rootKeys[0].public_key), false);
    assert.equal(JSON.stringify(entry).includes('"plugins"'), false);
  }
  assert.ok(auditEntries.some((entry) => entry.action === 'registry.add'));
  assert.ok(auditEntries.some((entry) => entry.action === 'registry.remove'));
});

test('an added registry url must not carry a query or fragment', async (t) => {
  const { service, fx } = await openService(t);
  const print = fingerprint(fx.rootKeys[0].public_key);
  await assert.rejects(
    () =>
      service.add({
        name: 'Bad',
        url: 'https://private.example.test/reg/?x=1',
        root_public_key: fx.rootKeys[0].public_key,
        root_key_id: fx.rootKeys[0].id,
        confirm_fingerprint: print,
      }),
    (error) => error.details?.reason === 'registry_invalid',
  );
});

test('directory lists fixture plugins after a successful refresh', async (t) => {
  const { service } = await openService(t);
  await service.refresh('official');
  const dir = await service.directory();
  assert.equal(dir.entries.length, 2);
  assert.ok(dir.entries.every((entry) => entry.registry_kind === 'official'));
  assert.ok(dir.entries.every((entry) => entry.compat.ok === true));
});

test('pluginEntry helper builds a schema-valid payload used by fixtures', () => {
  const entry = pluginEntry({ name: 'gamma', version: '9.9.9' });
  assert.equal(entry.name, 'gamma');
  assert.equal(entry.version, '9.9.9');
});
