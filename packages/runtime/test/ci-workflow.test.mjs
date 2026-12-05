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

/** Top-level job names from a workflow file (2-space indent under `jobs:`). */
function jobNames(text) {
  const names = [];
  let inJobs = false;
  for (const line of text.split('\n')) {
    if (/^jobs:\s*$/.test(line)) {
      inJobs = true;
      continue;
    }
    if (!inJobs) continue;
    if (/^[a-zA-Z]/.test(line) && !line.startsWith(' ')) break;
    const match = /^ {2}([a-zA-Z0-9_-]+):\s*$/.exec(line);
    if (match) names.push(match[1]);
  }
  return names;
}

test('merge gate carries PostgreSQL 18 jobs and never latest or password literals', () => {
  assert.match(ci, /permissions:\s*\n\s*contents:\s*read/);
  const names = jobNames(ci);
  for (const name of [
    'postgres',
    'postgres-worker',
    'scope-two-tenant',
    'outbox-soak',
    'crash-matrix',
    'n1',
    'conformance-pg18',
  ]) {
    assert.ok(names.includes(name), name);
  }
  assert.ok(ci.includes('postgres:18') || /image:\s*postgres:18/.test(ci));
  assert.ok(!/image:\s*postgres:16/.test(ci), 'PostgreSQL 16 belongs in nightly');
  assert.ok(ci.includes('POSTGRES_HOST_AUTH_METHOD: trust'));
  assert.ok(ci.includes('--tmpfs /var/lib/postgresql'));
  assert.ok(ci.includes('ALTER SYSTEM SET fsync = off'));
  assert.ok(ci.includes('SHOW fsync'));
  assert.ok(ci.includes('test:pg:worker'));
  assert.ok(ci.includes('check:n1') || ci.includes('check-n1.mjs'));
  assert.ok(ci.includes('"26.13.0"') && ci.includes('"24.15.0"'));
  assert.doesNotMatch(ci, /image:\s*\S*latest/);
  assert.doesNotMatch(ci, /POSTGRES_PASSWORD=/);
  assert.ok(!ci.includes('secrets.') || [...ci.matchAll(/secrets\.([A-Z_]+)/g)].every((m) => m[1]));
});

test('nightly hosts PostgreSQL 16 and 19 plus long soak crash and n1', () => {
  assert.match(nightly, /permissions:\s*\n\s*contents:\s*read/);
  assert.ok(nightly.includes('schedule:') && nightly.includes('workflow_dispatch'));
  const names = jobNames(nightly);
  for (const name of ['postgres-19', 'postgres-matrix-long', 'soak-long', 'crash-long', 'n1']) {
    assert.ok(names.includes(name), name);
  }
  assert.ok(
    nightly.includes('postgres:16') ||
      nightly.includes('pg: "16"') ||
      /postgres:\$\{\{\s*matrix\.pg\s*\}\}/.test(nightly),
  );
  assert.ok(nightly.includes('postgres:19') || /pg:\s*"19"/.test(nightly));
  assert.doesNotMatch(nightly, /image:\s*\S*latest/);
});

test('runtime scripts name the postgres and schema-compatibility commands', () => {
  for (const name of [
    'test:pg',
    'test:pg:worker',
    'test:pg:timing',
    'test:pg:budget',
    'test:conformance:pg',
    'test:conformance-pg',
    'test:readpath',
    'check:n1',
    'compose:secrets',
  ]) {
    assert.equal(typeof pkg.scripts[name], 'string', name);
  }
});
