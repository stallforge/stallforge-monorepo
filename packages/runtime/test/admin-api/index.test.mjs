import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ADMIN_API_MODULES, loadModules } from '../../src/admin-api/index.mjs';

test('ADMIN_API_MODULES lists the static routes module', () => {
  assert.deepEqual([...ADMIN_API_MODULES], ['static.routes.mjs']);
});

test('loadModules refuses a routes file without createRoutes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-api-'));
  try {
    fs.writeFileSync(path.join(dir, 'broken.routes.mjs'), 'export const routes = [];\n');
    await assert.rejects(() => loadModules(dir), /must export createRoutes/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadModules loads createRoutes from a directory', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = path.join(here, '../../src/admin-api');
  const loaded = await loadModules(source);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0][0], 'static.routes.mjs');
  assert.equal(typeof loaded[0][1], 'function');
});
