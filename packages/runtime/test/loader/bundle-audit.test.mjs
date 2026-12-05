import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeParts, pluginSource, writePlugin } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

test('a mismatched bundle hash is refused before import and a matching one loads with a fresh load key', async (t) => {
  const parts = await makeParts({ dormancy: 'off' });
  t.after(() => parts.close());
  const marker = 'globalThis.__bundle_marker = (globalThis.__bundle_marker ?? 0) + 1;';
  delete globalThis.__bundle_marker;
  await parts.install('good', { source: `${marker}\n${pluginSource('good')}` });

  const bad = writePlugin(parts.paths.plugins, 'bad', {
    source: `${marker}\n${pluginSource('bad')}`,
    hashed: true,
  });
  // Corrupt the on-disk bytes while leaving the registry hash pointing at the old digest.
  fs.writeFileSync(
    path.join(bad.dir, `${bad.sha}.mjs`),
    Buffer.from(`${marker}\nexport default { async activate() {} };\n`),
  );
  parts.entries.push({ name: 'bad', dir: 'bad', enabled: true, trust: 'reviewed' });
  parts.writeList(parts.entries);

  const loader = await parts.makeLoader();
  const summary = await loader.loadAll();
  const by = Object.fromEntries(summary.plugins.map((plugin) => [plugin.name, plugin]));
  assert.equal(by.good.state, 'active');
  assert.equal(by.bad.state, 'refused');
  assert.equal(by.bad.reason, 'bundle_hash_mismatch');
  assert.equal(globalThis.__bundle_marker, 1);

  const firstLoads = loader.status().loads;
  await loader.deactivate('good', { reason: 'operator' });
  await loader.activate('good', { actor: { type: 'system' } });
  assert.ok(loader.status().loads > firstLoads);
  assert.equal(globalThis.__bundle_marker, 2);

  // DIFFERENCE: bundles are written by the operator (or the build tool) before the loader sees them;
  // the loader verifies the hash before import and never runs a package manager.
  const changed = writePlugin(parts.paths.plugins, 'good', {
    source: `${marker}\n${pluginSource('good', { extra: 'nudge: async () => ({ ok: true }),' })}`,
  });
  assert.notEqual(changed.sha, bad.sha);
});

test('loader, plugin-admin and swap never spawn a package manager or install script', () => {
  const roots = ['src/loader', 'src/plugin-admin', 'src/http/swap.mjs'].map((rel) => path.join(ROOT, rel));
  const forbidden =
    /\b(?:child_process|spawnSync|execSync|npm\s+install|yarn\s+install|pnpm\s+install|bun\s+install)\b/;
  const files = [];
  for (const root of roots) {
    if (fs.statSync(root).isFile()) files.push(root);
    else {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.mjs')) files.push(path.join(root, entry.name));
      }
    }
  }
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(forbidden.test(text), false, file);
  }
});

test('the plugin list is written only by rename of a temporary file', () => {
  const text = fs.readFileSync(path.join(ROOT, 'src/loader/list.mjs'), 'utf8');
  assert.match(text, /fs\.renameSync\(temporary,\s*file\)/);
  assert.match(text, /\.tmp/);
});
