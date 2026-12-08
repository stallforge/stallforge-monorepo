import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ADMIN_API_MODULES, loadModules } from '../../src/admin-api/index.mjs';

const adminApiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src/admin-api');
const expectedModules = fs
  .readdirSync(adminApiDir)
  .filter((entry) => entry.endsWith('.routes.mjs'))
  .sort();

test('ADMIN_API_MODULES lists every routes module in the folder', () => {
  assert.deepEqual([...ADMIN_API_MODULES], expectedModules);
  assert.ok(ADMIN_API_MODULES.includes('static.routes.mjs'));
  assert.ok(ADMIN_API_MODULES.includes('screens.routes.mjs'));
  assert.ok(ADMIN_API_MODULES.includes('plugin-screens.routes.mjs'));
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
  const loaded = await loadModules(adminApiDir);
  assert.equal(loaded.length, expectedModules.length);
  assert.deepEqual(
    loaded.map(([name]) => name),
    expectedModules,
  );
  assert.ok(loaded.every(([, create]) => typeof create === 'function'));
});
