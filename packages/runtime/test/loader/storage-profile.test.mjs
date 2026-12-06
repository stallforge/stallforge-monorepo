import assert from 'node:assert/strict';
import test from 'node:test';
import { SCAN_PROFILES, STORAGE_NODE_BUILTINS, scan } from '@stallforge/plugin-sdk/scan';

test('the storage profile is registered beside database-driver', () => {
  assert.ok(Object.hasOwn(SCAN_PROFILES, 'storage'));
  assert.ok(Object.hasOwn(SCAN_PROFILES, 'database-driver'));
  assert.deepEqual([...STORAGE_NODE_BUILTINS], ['fs', 'fs/promises', 'crypto']);
});

test('a file-storage style source passes under the storage profile and fails without it', () => {
  const source = `
import fs from 'node:fs';
import { open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
export default { async activate() {}, async dispose() {} };
export const handlers = { async ping() { return { ok: typeof fs.existsSync === 'function' && typeof createHash === 'function' }; } };
`;
  assert.equal(scan(source, { profile: 'storage' }).ok, true);
  assert.equal(scan(source).ok, false);
  assert.ok(scan(source).errors.some((item) => item.rule === 'forbidden-import'));
});

test('a catalog-style plugin importing fs is still refused without the storage profile', () => {
  const source = "import fs from 'node:fs';\nexport default { async activate() {}, async dispose() {} };\n";
  const result = scan(source, { capabilities: ['data:own'] });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.rule === 'forbidden-import'));
});

test('database-driver still refuses fs and storage still refuses net', () => {
  assert.ok(
    scan("import fs from 'node:fs';", { profile: 'database-driver' }).errors.some((e) => e.rule === 'forbidden-import'),
  );
  assert.ok(
    scan("import net from 'node:net';", { profile: 'storage' }).errors.some((e) => e.rule === 'forbidden-import'),
  );
});
