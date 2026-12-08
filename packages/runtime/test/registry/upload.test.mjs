import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { packBundle } from '#contracts/src/registry/bundle-file.mjs';
import { adminSession, variable } from '../kernel/helpers.mjs';
import { pluginSource, writePlugin } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';

const ROUTED = {
  policies: [{ resource: 'greeting', operations: ['read'] }],
  routes: [{ method: 'GET', path: '/greet/:who', handler: 'greet', policy: 'greeting:read' }],
};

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

function buildFixture(t, { name = 'upload-widget', version = '1.0.0', manifest = {}, source } = {}) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-plugin-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, name, {
    manifest: {
      type: 'example',
      version,
      capabilities: [],
      ...ROUTED,
      ...manifest,
    },
    source: source ?? pluginSource(name),
  });
  return written;
}

async function bootUploadWorld(t) {
  const h = await bootMixed(t, {
    data: [],
    env: { ...variable('GATE_DRAIN_MS', '500') },
  });
  const admin = await adminSession(h);
  const enabled = await h.call('PUT', '/api/plugins/unreviewed-setting', {
    token: admin.token,
    body: { enabled: true, confirm: true },
  });
  assert.equal(enabled.status, 200, await enabled.text());
  return { h, admin };
}

test('a packed fixture bundle installs as an unreviewed active plugin', async (t) => {
  const fixture = buildFixture(t);
  const { h, admin } = await bootUploadWorld(t);
  const packed = packBundle(walkFiles(fixture.dir));
  const file_base64 = packed.toString('base64');

  const checked = await h.call('POST', '/api/registry/upload/check', {
    token: admin.token,
    body: { file_base64 },
  });
  assert.equal(checked.status, 200, await checked.clone().text());
  const model = await checked.json();
  assert.equal(model.source.kind, 'upload');
  assert.equal(model.reviewed, false);
  assert.equal(model.confirm_required.unreviewed, true);
  assert.equal(model.blocked, null);
  const pluginsBefore = fs.existsSync(path.join(h.dir, 'plugins'))
    ? fs.readdirSync(path.join(h.dir, 'plugins')).filter((name) => !name.startsWith('.'))
    : [];
  assert.deepEqual(pluginsBefore, []);

  const confirm = {
    capabilities: model.confirm_required.capabilities,
    network_domains: model.confirm_required.network_domains,
    unreviewed: true,
  };
  const installed = await h.call('POST', '/api/registry/upload/install', {
    token: admin.token,
    body: { file_base64, confirm },
  });
  const body = await installed.json();
  assert.equal(installed.status, 200, JSON.stringify(body));
  assert.equal(body.state, 'active');
  assert.equal(body.plugin, fixture.manifest.name);

  const list = JSON.parse(fs.readFileSync(path.join(h.dir, 'plugins.json'), 'utf8'));
  assert.equal(list.find((item) => item.name === fixture.manifest.name).trust, 'unreviewed');

  const row = await h.kernel.store.get(`SELECT * FROM plugin_installs WHERE plugin = ?`, [fixture.manifest.name]);
  assert.ok(row);
  assert.equal(row.source_kind, 'upload');
  assert.equal(row.registry_id, null);

  const audit = await h.kernel.store.get(
    `SELECT outcome, details_json FROM audit_log WHERE action = 'plugin.install' AND outcome = 'success' ORDER BY occurred_at DESC LIMIT 1`,
    [],
  );
  assert.ok(audit);
  assert.equal(JSON.parse(audit.details_json).source, 'upload');

  const again = await h.call('POST', '/api/registry/upload/install', {
    token: admin.token,
    body: { file_base64, confirm },
  });
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error?.details?.reason, 'already_installed');
});

test('check route does not write plugins or list entries', async (t) => {
  const fixture = buildFixture(t, { name: 'check-only' });
  const { h, admin } = await bootUploadWorld(t);
  const beforeList = fs.existsSync(path.join(h.dir, 'plugins.json'))
    ? fs.readFileSync(path.join(h.dir, 'plugins.json'), 'utf8')
    : '';
  const packed = packBundle(walkFiles(fixture.dir));
  const checked = await h.call('POST', '/api/registry/upload/check', {
    token: admin.token,
    body: { file_base64: packed.toString('base64') },
  });
  assert.equal(checked.status, 200);
  assert.equal(fs.readFileSync(path.join(h.dir, 'plugins.json'), 'utf8'), beforeList);
  const installs = await h.kernel.store.all('SELECT plugin FROM plugin_installs', []);
  assert.equal(installs.length, 0);
});
