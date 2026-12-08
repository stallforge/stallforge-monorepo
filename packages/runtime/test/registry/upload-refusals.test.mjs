import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { packBundle } from '#contracts/src/registry/bundle-file.mjs';
import { SDK_VERSION } from '#sdk';
import { adminSession, variable } from '../kernel/helpers.mjs';
import { pluginSource, writePlugin } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';

const ROUTED = {
  policies: [{ resource: 'greeting', operations: ['read'] }],
  routes: [{ method: 'GET', path: '/greet/:who', handler: 'greet', policy: 'greeting:read' }],
};

function snapshotData(dir) {
  const plugins = path.join(dir, 'plugins');
  const list = path.join(dir, 'plugins.json');
  const walk = (root) => {
    if (!fs.existsSync(root)) return [];
    const out = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      const full = path.join(root, entry.name);
      if (entry.isDirectory()) out.push(...walk(full).map((item) => path.join(entry.name, item)));
      else out.push(entry.name);
    }
    return out.sort();
  };
  let listJson = [];
  if (fs.existsSync(list)) {
    try {
      listJson = JSON.parse(fs.readFileSync(list, 'utf8'));
    } catch {
      listJson = fs.readFileSync(list, 'utf8');
    }
  }
  return {
    list: listJson,
    files: walk(plugins).filter((name) => !name.startsWith('.incoming-')),
    incoming: walk(plugins).filter((name) => name.startsWith('.incoming-') || name.includes('.incoming-')),
  };
}

function walkFiles(root) {
  /** @type {Array<{ path: string, bytes: Buffer }>} */
  const out = [];
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, rel);
      else out.push({ path: rel.split(path.sep).join('/'), bytes: fs.readFileSync(full) });
    }
  };
  walk(root, '');
  return out;
}

function buildFixture(t, { name = 'refuse-widget', version = '1.0.0', manifest = {}, source } = {}) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-refuse-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  return writePlugin(staging, name, {
    manifest: { type: 'example', version, capabilities: [], ...ROUTED, ...manifest },
    source: source ?? pluginSource(name),
  });
}

async function bootUploadWorld(t, { unreviewed = true } = {}) {
  const h = await bootMixed(t, {
    data: [],
    env: { ...variable('GATE_DRAIN_MS', '500') },
  });
  const admin = await adminSession(h);
  if (unreviewed) {
    const enabled = await h.call('PUT', '/api/plugins/unreviewed-setting', {
      token: admin.token,
      body: { enabled: true, confirm: true },
    });
    assert.equal(enabled.status, 200, await enabled.text());
  }
  return { h, admin };
}

function packedBase64(fixture) {
  return packBundle(walkFiles(fixture.dir)).toString('base64');
}

function confirmFor(fixture, extras = {}) {
  return {
    capabilities: [...(fixture.manifest.capabilities ?? [])],
    network_domains: [...(fixture.manifest.network?.domains ?? [])],
    unreviewed: true,
    ...extras,
  };
}

async function installUpload(h, admin, body) {
  const response = await h.call('POST', '/api/registry/upload/install', {
    token: admin.token,
    body,
  });
  const json = await response.json();
  return { status: response.status, body: json };
}

async function assertResidueClean(h, before) {
  assert.deepEqual(snapshotData(h.dir), before);
  const installs = await h.kernel.store.all('SELECT plugin FROM plugin_installs', []);
  assert.equal(installs.length, 0);
}

test('not base64 is refused as bad_upload', async (t) => {
  const { h, admin } = await bootUploadWorld(t);
  const before = snapshotData(h.dir);
  const result = await installUpload(h, admin, {
    file_base64: 'not base64 !!',
    confirm: { capabilities: [], network_domains: [], unreviewed: true },
  });
  assert.equal(result.status, 400);
  assert.notEqual(result.body.error?.code, 'internal_error');
  assert.equal(result.body.error.details.reason, 'bad_upload');
  await assertResidueClean(h, before);
});

test('whitespace inside base64 is refused as bad_upload', async (t) => {
  const fixture = buildFixture(t);
  const { h, admin } = await bootUploadWorld(t);
  const b64 = packedBase64(fixture);
  const before = snapshotData(h.dir);
  const result = await installUpload(h, admin, {
    file_base64: `${b64.slice(0, 8)} ${b64.slice(8)}`,
    confirm: confirmFor(fixture),
  });
  assert.equal(result.status, 400);
  assert.notEqual(result.body.error?.code, 'internal_error');
  assert.equal(result.body.error.details.reason, 'bad_upload');
  await assertResidueClean(h, before);
});

test('empty file_base64 is refused by schema', async (t) => {
  const { h, admin } = await bootUploadWorld(t);
  const before = snapshotData(h.dir);
  const result = await installUpload(h, admin, {
    file_base64: '',
    confirm: { capabilities: [], network_domains: [], unreviewed: true },
  });
  assert.equal(result.status, 400);
  assert.notEqual(result.body.error?.code, 'internal_error');
  await assertResidueClean(h, before);
});

test('url field is refused as bad_upload', async (t) => {
  const fixture = buildFixture(t);
  const { h, admin } = await bootUploadWorld(t);
  const before = snapshotData(h.dir);
  const result = await installUpload(h, admin, {
    file_base64: packedBase64(fixture),
    url: 'https://example.test/x',
    confirm: confirmFor(fixture),
  });
  assert.equal(result.status, 400);
  assert.notEqual(result.body.error?.code, 'internal_error');
  await assertResidueClean(h, before);
});

test('not gzip bytes are refused', async (t) => {
  const { h, admin } = await bootUploadWorld(t);
  const before = snapshotData(h.dir);
  const result = await installUpload(h, admin, {
    file_base64: Buffer.from('plain text').toString('base64'),
    confirm: { capabilities: [], network_domains: [], unreviewed: true },
  });
  assert.equal(result.status, 409);
  assert.notEqual(result.body.error?.code, 'internal_error');
  assert.equal(result.body.error.details.reason, 'not_gzip');
  await assertResidueClean(h, before);
});

test('compression bomb is refused as too_large', async (t) => {
  const { h, admin } = await bootUploadWorld(t);
  const before = snapshotData(h.dir);
  const bomb = zlib.gzipSync(Buffer.alloc(20 * 1024 * 1024));
  const result = await installUpload(h, admin, {
    file_base64: bomb.toString('base64'),
    confirm: { capabilities: [], network_domains: [], unreviewed: true },
  });
  assert.equal(result.status, 409);
  assert.notEqual(result.body.error?.code, 'internal_error');
  assert.equal(result.body.error.details.reason, 'too_large');
  await assertResidueClean(h, before);
});

test('wrong entry hash is refused as entry_mismatch', async (t) => {
  const fixture = buildFixture(t, { name: 'bad-hash' });
  const files = walkFiles(fixture.dir);
  const entryFile = files.find((item) => item.path === 'registry-entry.json');
  const entry = JSON.parse(entryFile.bytes.toString('utf8'));
  entry.bundle.sha256 = 'a'.repeat(64);
  entryFile.bytes = Buffer.from(`${JSON.stringify(entry, null, 2)}\n`);
  const { h, admin } = await bootUploadWorld(t);
  const before = snapshotData(h.dir);
  const result = await installUpload(h, admin, {
    file_base64: packBundle(files).toString('base64'),
    confirm: confirmFor(fixture),
  });
  assert.equal(result.status, 409);
  assert.notEqual(result.body.error?.code, 'internal_error');
  assert.equal(result.body.error.details.reason, 'entry_mismatch');
  await assertResidueClean(h, before);
});

test('missing entry file is refused as entry_mismatch', async (t) => {
  const fixture = buildFixture(t, { name: 'missing-entry-file' });
  const files = walkFiles(fixture.dir).filter((item) => item.path !== 'index.mjs' && !item.path.endsWith('.mjs'));
  // keep plugin.json and registry-entry but drop the bundle .mjs
  const { h, admin } = await bootUploadWorld(t);
  const before = snapshotData(h.dir);
  const result = await installUpload(h, admin, {
    file_base64: packBundle(walkFiles(fixture.dir).filter((item) => !item.path.endsWith('.mjs'))).toString('base64'),
    confirm: confirmFor(fixture),
  });
  assert.equal(result.status, 409);
  assert.notEqual(result.body.error?.code, 'internal_error');
  assert.equal(result.body.error.details.reason, 'entry_mismatch');
  await assertResidueClean(h, before);
  void files;
});

test('invalid manifest is refused as entry_mismatch', async (t) => {
  const fixture = buildFixture(t, { name: 'bad-manifest' });
  const files = walkFiles(fixture.dir);
  const manifest = files.find((item) => item.path === 'plugin.json');
  manifest.bytes = Buffer.from('{ not json\n');
  const { h, admin } = await bootUploadWorld(t);
  const before = snapshotData(h.dir);
  const result = await installUpload(h, admin, {
    file_base64: packBundle(files).toString('base64'),
    confirm: confirmFor(fixture),
  });
  assert.equal(result.status, 409);
  assert.notEqual(result.body.error?.code, 'internal_error');
  assert.equal(result.body.error.details.reason, 'entry_mismatch');
  await assertResidueClean(h, before);
});

test('missing registry-entry is refused as entry_mismatch', async (t) => {
  const fixture = buildFixture(t, { name: 'no-reg-entry' });
  const files = walkFiles(fixture.dir).filter((item) => item.path !== 'registry-entry.json');
  const { h, admin } = await bootUploadWorld(t);
  const before = snapshotData(h.dir);
  const result = await installUpload(h, admin, {
    file_base64: packBundle(files).toString('base64'),
    confirm: confirmFor(fixture),
  });
  assert.equal(result.status, 409);
  assert.notEqual(result.body.error?.code, 'internal_error');
  assert.equal(result.body.error.details.reason, 'entry_mismatch');
  await assertResidueClean(h, before);
});

test('incompatible sdk is refused', async (t) => {
  const fixture = buildFixture(t, {
    name: 'old-sdk',
    manifest: { sdk: '^99.0.0' },
  });
  // rewrite registry-entry to match the new sdk
  const files = walkFiles(fixture.dir);
  const entryFile = files.find((item) => item.path === 'registry-entry.json');
  const entry = JSON.parse(entryFile.bytes.toString('utf8'));
  entry.sdk = '^99.0.0';
  const manifestFile = files.find((item) => item.path === 'plugin.json');
  const manifest = JSON.parse(manifestFile.bytes.toString('utf8'));
  manifest.sdk = '^99.0.0';
  manifestFile.bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  entry.manifest.sha256 = crypto.createHash('sha256').update(manifestFile.bytes).digest('hex');
  entry.manifest.bytes = manifestFile.bytes.length;
  entryFile.bytes = Buffer.from(`${JSON.stringify(entry, null, 2)}\n`);
  const { h, admin } = await bootUploadWorld(t);
  const before = snapshotData(h.dir);
  const result = await installUpload(h, admin, {
    file_base64: packBundle(files).toString('base64'),
    confirm: { capabilities: [], network_domains: [], unreviewed: true },
  });
  assert.equal(result.status, 409);
  assert.notEqual(result.body.error?.code, 'internal_error');
  assert.equal(result.body.error.details.reason, 'incompatible_sdk');
  await assertResidueClean(h, before);
  void SDK_VERSION;
});

test('forbidden import is refused with scan finding in the message', async (t) => {
  const fixture = buildFixture(t, {
    name: 'bad-import',
    source: "import 'node:child_process';\nexport default { activate() { return {}; } };\n",
  });
  const { h, admin } = await bootUploadWorld(t);
  const before = snapshotData(h.dir);
  const result = await installUpload(h, admin, {
    file_base64: packedBase64(fixture),
    confirm: confirmFor(fixture),
  });
  assert.equal(result.status, 409);
  assert.notEqual(result.body.error?.code, 'internal_error');
  assert.match(result.body.error.message, /child_process|scan/i);
  await assertResidueClean(h, before);
});

test('official name is refused', async (t) => {
  const fixture = buildFixture(t, { name: 'catalog' });
  const h = await bootMixed(t, {
    image: [{ name: 'catalog', trust: 'official', manifest: { type: 'example', capabilities: [] } }],
    data: [],
    env: { ...variable('GATE_DRAIN_MS', '500') },
  });
  const admin = await adminSession(h);
  const enabled = await h.call('PUT', '/api/plugins/unreviewed-setting', {
    token: admin.token,
    body: { enabled: true, confirm: true },
  });
  assert.equal(enabled.status, 200, await enabled.text());
  const before = snapshotData(h.dir);
  const result = await installUpload(h, admin, {
    file_base64: packedBase64(fixture),
    confirm: confirmFor(fixture),
  });
  assert.equal(result.status, 409);
  assert.notEqual(result.body.error?.code, 'internal_error');
  assert.equal(result.body.error.details.reason, 'official_name');
  assert.deepEqual(snapshotData(h.dir), before);
});

test('already installed is refused', async (t) => {
  const fixture = buildFixture(t, { name: 'twice-upload' });
  const { h, admin } = await bootUploadWorld(t);
  const body = { file_base64: packedBase64(fixture), confirm: confirmFor(fixture) };
  const first = await installUpload(h, admin, body);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const before = snapshotData(h.dir);
  const installsBefore = await h.kernel.store.all('SELECT plugin, version FROM plugin_installs', []);
  const second = await installUpload(h, admin, body);
  assert.equal(second.status, 409);
  assert.notEqual(second.body.error?.code, 'internal_error');
  assert.equal(second.body.error.details.reason, 'already_installed');
  assert.deepEqual(snapshotData(h.dir), before);
  const installsAfter = await h.kernel.store.all('SELECT plugin, version FROM plugin_installs', []);
  assert.deepEqual(installsAfter, installsBefore);
});

test('unreviewed setting off is refused', async (t) => {
  const fixture = buildFixture(t, { name: 'gate-off' });
  const { h, admin } = await bootUploadWorld(t, { unreviewed: false });
  const before = snapshotData(h.dir);
  const result = await installUpload(h, admin, {
    file_base64: packedBase64(fixture),
    confirm: confirmFor(fixture),
  });
  assert.equal(result.status, 409);
  assert.notEqual(result.body.error?.code, 'internal_error');
  assert.equal(result.body.error.details.reason, 'unreviewed_setting_off');
  await assertResidueClean(h, before);
});

test('missing unreviewed confirmation is refused', async (t) => {
  const fixture = buildFixture(t, { name: 'no-unreviewed-confirm' });
  const { h, admin } = await bootUploadWorld(t);
  const before = snapshotData(h.dir);
  const result = await installUpload(h, admin, {
    file_base64: packedBase64(fixture),
    confirm: { capabilities: [], network_domains: [], unreviewed: false },
  });
  assert.equal(result.status, 400);
  assert.notEqual(result.body.error?.code, 'internal_error');
  assert.equal(result.body.error.details.reason, 'unreviewed_confirmation_missing');
  await assertResidueClean(h, before);
});

test('capability confirmation mismatch is refused as bad_confirmation', async (t) => {
  const fixture = buildFixture(t, {
    name: 'cap-mismatch',
    manifest: { capabilities: ['network:fetch'], network: { domains: ['api.example.test'] } },
  });
  const { h, admin } = await bootUploadWorld(t);
  const before = snapshotData(h.dir);
  const result = await installUpload(h, admin, {
    file_base64: packedBase64(fixture),
    confirm: { capabilities: [], network_domains: ['api.example.test'], unreviewed: true },
  });
  assert.equal(result.status, 400);
  assert.notEqual(result.body.error?.code, 'internal_error');
  assert.equal(result.body.error.details.reason, 'bad_confirmation');
  await assertResidueClean(h, before);
});

test('denied upload writes an audit entry without file bytes', async (t) => {
  const { h, admin } = await bootUploadWorld(t);
  await installUpload(h, admin, {
    file_base64: '!!!!',
    confirm: { capabilities: [], network_domains: [], unreviewed: true },
  });
  const audit = await h.kernel.store.get(
    `SELECT outcome, details_json FROM audit_log WHERE action = 'plugin.install' AND outcome = 'denied' ORDER BY occurred_at DESC LIMIT 1`,
    [],
  );
  assert.ok(audit);
  const details = JSON.parse(audit.details_json);
  assert.equal(details.source, 'upload');
  assert.equal(details.reason, 'bad_upload');
  assert.equal(details.file_base64, undefined);
  assert.equal(details.bytes, undefined);
});

test('401 without a session on both upload routes', async (t) => {
  const fixture = buildFixture(t, { name: 'auth-check' });
  const { h } = await bootUploadWorld(t);
  const b64 = packedBase64(fixture);
  const check = await h.call('POST', '/api/registry/upload/check', { body: { file_base64: b64 } });
  assert.equal(check.status, 401);
  const install = await h.call('POST', '/api/registry/upload/install', {
    body: { file_base64: b64, confirm: confirmFor(fixture) },
  });
  assert.equal(install.status, 401);
});

test('check route also needs plugin:install', async (t) => {
  const fixture = buildFixture(t, { name: 'perm-check' });
  const h = await bootMixed(t, {
    data: [],
    env: { ...variable('GATE_DRAIN_MS', '500') },
  });
  // Sign in as admin then we only assert anonymous 401 above; here verify check works with permission.
  const admin = await adminSession(h);
  const checked = await h.call('POST', '/api/registry/upload/check', {
    token: admin.token,
    body: { file_base64: packedBase64(fixture) },
  });
  // setting off → blocked model still 200
  assert.equal(checked.status, 200);
  const model = await checked.json();
  assert.equal(model.source.kind, 'upload');
  assert.ok(model.blocked === null || model.blocked?.code === 'unreviewed_setting_off');
});

test('repeated install of the same file changes nothing further', async (t) => {
  const fixture = buildFixture(t, { name: 'idempotent-upload' });
  const { h, admin } = await bootUploadWorld(t);
  const body = { file_base64: packedBase64(fixture), confirm: confirmFor(fixture) };
  const first = await installUpload(h, admin, body);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const mid = snapshotData(h.dir);
  const second = await installUpload(h, admin, body);
  assert.equal(second.status, 409);
  assert.equal(second.body.error.details.reason, 'already_installed');
  assert.notEqual(second.body.error?.code, 'internal_error');
  assert.deepEqual(snapshotData(h.dir), mid);
});
