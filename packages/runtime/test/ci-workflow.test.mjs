import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const monorepoRoot = path.resolve(pkgRoot, '../..');
const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const ci = read(monorepoRoot, '.github/workflows/ci.yml');
const nightly = read(monorepoRoot, '.github/workflows/nightly.yml');
const pkg = JSON.parse(read(pkgRoot, 'package.json'));

test('both Node versions run on the unit job and every runtime check script is named', () => {
  assert.ok(ci.includes('"26.13.0"') && ci.includes('"24.15.0"'));
  assert.ok(!ci.includes('continue-on-error') && !/if:\s*false/.test(ci));
  assert.ok(ci.includes('EXPECTED'));
  assert.ok(ci.includes('Confirm the Node version that runs'));
  for (const name of ['check:deps', 'check:routes', 'check:boundaries', 'check:sqlite-api']) {
    assert.equal(typeof pkg.scripts[name], 'string', name);
    assert.ok(ci.includes(`npm run ${name}`), name);
  }
  assert.ok(ci.includes('npm run test:unit'));
  assert.ok(ci.includes('npm run slot-suites:check'));
  assert.ok(ci.includes('npm audit --omit=dev') || nightly.includes('npm audit'));
  assert.ok(/^ {2}image:/m.test(ci), 'image job');
  assert.ok(ci.includes('smoke:container') || ci.includes('container-smoke'));
  assert.equal(typeof pkg.scripts['check:all'], 'string');
  assert.equal(typeof pkg.scripts['image:build'], 'string');
  assert.equal(typeof pkg.scripts['smoke:container'], 'string');
});

test('every action is pinned to a full commit hash', () => {
  for (const text of [ci, nightly]) {
    const uses = [...text.matchAll(/uses:\s*(\S+)/g)].map((match) => match[1]);
    assert.ok(uses.length >= 2);
    for (const item of uses) assert.match(item, /@[0-9a-f]{40}$/, item);
  }
});

test('the nightly job checks the node:sqlite surface on both lines on a schedule', () => {
  assert.ok(nightly.includes('schedule:') && nightly.includes('"26"') && nightly.includes('"24"'));
  assert.ok(nightly.includes('tools/check-sqlite-api.mjs') || nightly.includes('check:sqlite-api'));
});
