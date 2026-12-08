import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CHILD_HOST_FILE, sdkDirectory } from '../../src/child/supervisor.mjs';

const SDK_FILES = ['facade.mjs', 'transport-loopback.mjs', 'plain.mjs'];

function importSpecifiers(source) {
  const found = [];
  const staticRe = /\bimport\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const dynamicRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const re of [staticRe, dynamicRe]) {
    for (;;) {
      const match = re.exec(source);
      if (match === null) break;
      found.push(match[1]);
    }
  }
  return found;
}

function assertClosure(file, allowedRelatives) {
  const source = fs.readFileSync(file, 'utf8');
  const allowed = new Set(allowedRelatives);
  for (const spec of importSpecifiers(source)) {
    if (spec.startsWith('node:')) continue;
    if (allowed.has(spec) || allowed.has(path.basename(spec))) continue;
    assert.fail(`${path.basename(file)} imports ${spec}, which is outside the child closure`);
  }
}

test('child-host and the three SDK files import only node built-ins and each other', () => {
  assertClosure(CHILD_HOST_FILE, []);
  const dir = sdkDirectory();
  for (const name of SDK_FILES) {
    assertClosure(path.join(dir, name), SDK_FILES.map((file) => `./${file}`).concat(SDK_FILES));
  }
  // Sanity: the host file itself is the entry under permission.
  assert.equal(path.basename(CHILD_HOST_FILE), 'child-host.mjs');
  assert.ok(fs.existsSync(fileURLToPath(import.meta.url)));
});
