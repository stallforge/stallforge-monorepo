import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { packBundle } from '#contracts/src/registry/bundle-file.mjs';
import { plugin } from '../../src/commands/plugin.mjs';
import { envName } from '../../src/config/index.mjs';
import { createInstalls } from '../../src/registry/installs.mjs';
import { EXIT } from '../../src/runtime/exit-codes.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { pluginSource, writePlugin } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';

const ROUTED = {
  policies: [{ resource: 'greeting', operations: ['read'] }],
  routes: [{ method: 'GET', path: '/greet/:who', handler: 'greet', policy: 'greeting:read' }],
};

function buffers() {
  const out = { stdout: '', stderr: '' };
  return {
    streams: {
      stdout: {
        write: (chunk) => {
          out.stdout += chunk;
        },
      },
      stderr: {
        write: (chunk) => {
          out.stderr += chunk;
        },
      },
    },
    stdout: () => out.stdout,
    stderr: () => out.stderr,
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

function snapshot(dir) {
  const plugins = path.join(dir, 'plugins');
  const listPath = path.join(dir, 'plugins.json');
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
  return {
    list: fs.existsSync(listPath) ? JSON.parse(fs.readFileSync(listPath, 'utf8')) : [],
    files: walk(plugins).filter((name) => !name.startsWith('.incoming-')),
    incoming: walk(plugins).filter((name) => name.includes('.incoming-')),
  };
}

test('plugin approve records the approval for the exact capability list and audits it', async (t) => {
  const h = await bootMixed(t, {
    data: [
      {
        name: 'approve-demo',
        manifest: {
          type: 'example',
          capabilities: ['events:subscribe'],
          events: { subscribes: ['ping'] },
        },
        source: pluginSource('approve-demo'),
      },
    ],
  });
  await h.stop();
  const out = buffers();
  const code = await plugin({
    argv: ['approve', 'approve-demo', '--capabilities', 'events:subscribe'],
    env: { [envName('DATA_DIR')]: h.dir },
    ...out.streams,
  });
  assert.equal(code, EXIT.ok, out.stderr());
  const { store } = await prepareSystemStore({ dataDir: h.dir });
  try {
    const rows = await store.all(
      `SELECT outcome, action FROM audit_log WHERE action = 'plugin.approve' ORDER BY occurred_at`,
      [],
    );
    assert.ok(rows.some((row) => row.outcome === 'success'));
  } finally {
    await store.close();
  }
});

test('install-bundle places a disabled unreviewed entry and prints the next two commands', async (t) => {
  const h = await bootMixed(t, { data: [] });
  await h.stop();

  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'install-bundle-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, 'offline-widget', {
    manifest: { type: 'example', version: '1.0.0', capabilities: [], ...ROUTED },
    source: pluginSource('offline-widget'),
  });
  const bundleFile = path.join(staging, 'offline-widget.plugin-bundle');
  fs.writeFileSync(bundleFile, packBundle(walkFiles(written.dir)));

  const out = buffers();
  const code = await plugin({
    argv: ['install-bundle', bundleFile],
    env: { [envName('DATA_DIR')]: h.dir },
    ...out.streams,
  });
  assert.equal(code, EXIT.ok, out.stderr());
  assert.match(out.stdout(), /installed offline-widget 1\.0\.0 as unreviewed and disabled/);
  assert.match(out.stdout(), /next: plugin approve offline-widget --capabilities/);
  assert.match(out.stdout(), /turn the plugin on/);

  const folder = path.join(h.dir, 'plugins', 'offline-widget-1.0.0');
  assert.ok(fs.existsSync(path.join(folder, 'plugin.json')));
  const list = JSON.parse(fs.readFileSync(path.join(h.dir, 'plugins.json'), 'utf8'));
  const entry = list.find((item) => item.name === 'offline-widget');
  assert.ok(entry);
  assert.equal(entry.enabled, false);
  assert.equal(entry.trust, 'unreviewed');

  const { store } = await prepareSystemStore({ dataDir: h.dir });
  try {
    const row = await store.get(`SELECT * FROM plugin_installs WHERE plugin = ?`, ['offline-widget']);
    assert.ok(row);
    assert.equal(row.source_kind, 'upload');
  } finally {
    await store.close();
  }
  assert.deepEqual(
    fs.readdirSync(path.join(h.dir, 'plugins')).filter((name) => name.startsWith('.incoming-')),
    [],
  );
});

test('install-bundle refuses and leaves everything unchanged', async (t) => {
  const h = await bootMixed(t, { data: [] });
  await h.stop();
  const before = snapshot(h.dir);

  const outMissing = buffers();
  assert.equal(
    await plugin({
      argv: ['install-bundle', path.join(h.dir, 'missing.plugin-bundle')],
      env: { [envName('DATA_DIR')]: h.dir },
      ...outMissing.streams,
    }),
    EXIT.config,
  );
  assert.deepEqual(snapshot(h.dir), before);

  const nowhere = buffers();
  assert.equal(
    await plugin({
      argv: ['install-bundle', path.join(h.dir, 'x.plugin-bundle')],
      env: { [envName('DATA_DIR')]: path.join(h.dir, 'does-not-exist') },
      ...nowhere.streams,
    }),
    EXIT.config,
  );
  assert.match(nowhere.stderr(), /no system store|ENOENT|no such file|not found|system store/i);

  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'install-bundle-bad-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, 'corrupt-widget', {
    manifest: { type: 'example', version: '1.0.0', capabilities: [], ...ROUTED },
    source: pluginSource('corrupt-widget'),
  });
  const badFile = path.join(staging, 'corrupt.plugin-bundle');
  fs.writeFileSync(badFile, Buffer.from('not-a-bundle'));
  const outBad = buffers();
  assert.equal(
    await plugin({
      argv: ['install-bundle', badFile],
      env: { [envName('DATA_DIR')]: h.dir },
      ...outBad.streams,
    }),
    EXIT.config,
  );
  assert.match(outBad.stderr(), /not_gzip/);
  assert.deepEqual(snapshot(h.dir), before);
  void written;
});

test('install-bundle refuses an already installed name', async (t) => {
  const h = await bootMixed(t, {
    data: [
      {
        name: 'taken-widget',
        manifest: { type: 'example', capabilities: [], ...ROUTED },
        source: pluginSource('taken-widget'),
      },
    ],
  });
  await h.stop();
  const before = snapshot(h.dir);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'install-bundle-taken-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, 'taken-widget', {
    manifest: { type: 'example', version: '2.0.0', capabilities: [], ...ROUTED },
    source: pluginSource('taken-widget'),
  });
  const bundleFile = path.join(staging, 'taken.plugin-bundle');
  fs.writeFileSync(bundleFile, packBundle(walkFiles(written.dir)));
  const out = buffers();
  assert.equal(
    await plugin({
      argv: ['install-bundle', bundleFile],
      env: { [envName('DATA_DIR')]: h.dir },
      ...out.streams,
    }),
    EXIT.config,
  );
  assert.match(out.stderr(), /already_installed/);
  assert.deepEqual(snapshot(h.dir), before);
});

test('plugin with an unknown verb prints both verbs', async () => {
  const out = buffers();
  const code = await plugin({
    argv: ['wat'],
    env: {},
    ...out.streams,
  });
  assert.equal(code, EXIT.config);
  assert.match(out.stderr(), /plugin approve/);
  assert.match(out.stderr(), /plugin install-bundle/);
});

test('createInstalls is available for offline placement', () => {
  assert.equal(typeof createInstalls, 'function');
});

test('install-bundle without a file argument is a usage error', async () => {
  const out = buffers();
  const code = await plugin({
    argv: ['install-bundle'],
    env: {},
    ...out.streams,
  });
  assert.equal(code, EXIT.config);
  assert.match(out.stderr(), /plugin install-bundle/);
});

test('install-bundle refuses extra arguments', async () => {
  const out = buffers();
  const code = await plugin({
    argv: ['install-bundle', 'one.plugin-bundle', 'two'],
    env: {},
    ...out.streams,
  });
  assert.equal(code, EXIT.config);
  assert.match(out.stderr(), /usage/);
});
