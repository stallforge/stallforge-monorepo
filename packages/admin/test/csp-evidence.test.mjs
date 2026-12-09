import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkEvidence } from './support/check-evidence.mjs';
import { writeEvidence } from './support/evidence-writer.mjs';

function tempFolder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csp-evidence-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const GOOD = () => ({
  browser: 'chromium 1255',
  shell: {
    csp_violations: 0,
    react_instances: 1,
    inline_script_bodies_besides_import_map: 0,
    first_load_kb: 180,
  },
  tier3: { rendered: true, module_kb: 1 },
  kit: {
    components: [
      { name: 'button', violations: 0 },
      { name: 'dialog', violations: 0 },
      { name: 'select', violations: 0 },
      { name: 'text-field', violations: 0 },
      { name: 'checkbox', violations: 0 },
      { name: 'switch', violations: 0 },
      { name: 'tabs', violations: 0 },
      { name: 'menu', violations: 0 },
      { name: 'toast', violations: 0 },
      { name: 'table', violations: 0 },
      { name: 'badge', violations: 0 },
    ],
  },
  control: { violations: 2, bundled_react_instances: 2 },
});

test('writes nothing and returns false when no folder is given', (t) => {
  const dir = tempFolder(t);
  const saved = process.env.EVIDENCE_DIR;
  delete process.env.EVIDENCE_DIR;
  t.after(() => {
    if (saved !== undefined) process.env.EVIDENCE_DIR = saved;
  });
  assert.equal(writeEvidence('08', GOOD()), false);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('writes valid spike-08 JSON into a folder', (t) => {
  const dir = tempFolder(t);
  assert.equal(writeEvidence('08', GOOD(), dir), true);
  const file = path.join(dir, 'spike-08.json');
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(parsed.format, 1);
  assert.equal(parsed.spike, '08');
  assert.equal(parsed.producer, 'admin csp evidence');
  assert.ok(Date.parse(parsed.produced_at) <= Date.now());
  assert.equal(checkEvidence(file), true);
});

test('refuses a string over 80 characters without throwing', (t) => {
  const dir = tempFolder(t);
  assert.equal(writeEvidence('08', { ...GOOD(), browser: 'x'.repeat(81) }, dir), false);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('refuses a string that holds an address without throwing', (t) => {
  const dir = tempFolder(t);
  assert.equal(writeEvidence('08', { ...GOOD(), browser: 'https://browser.example.test' }, dir), false);
  assert.deepEqual(fs.readdirSync(dir), []);
});

function checkBody(t, body) {
  const file = path.join(tempFolder(t), 'spike-08.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      format: 1,
      spike: '08',
      produced_at: '2020-01-01T00:00:00.000Z',
      producer: 'admin csp evidence',
      ...body,
    }),
  );
  return () => checkEvidence(file);
}

test('check-evidence accepts a good file', (t) => {
  assert.equal(checkBody(t, GOOD())(), true);
});

const DEFECTS = {
  'an extra key': (b) => {
    b.extra = 1;
  },
  'too few kit components': (b) => {
    b.kit.components.length = 5;
  },
  'control violations below 1': (b) => {
    b.control.violations = 0;
  },
  'bundled react not 2': (b) => {
    b.control.bundled_react_instances = 1;
  },
  'a produced_at in the future': (b) => {
    b.produced_at = '2999-01-01T00:00:00.000Z';
  },
  'an address in a string': (b) => {
    b.producer = 'https://admin.example.test';
  },
};
for (const [name, mutate] of Object.entries(DEFECTS)) {
  test(`check-evidence rejects ${name}`, (t) => {
    const body = {
      format: 1,
      spike: '08',
      produced_at: '2020-01-01T00:00:00.000Z',
      producer: 'admin csp evidence',
      ...GOOD(),
    };
    mutate(body);
    const file = path.join(tempFolder(t), 'spike-08.json');
    fs.writeFileSync(file, JSON.stringify(body));
    assert.throws(() => checkEvidence(file));
  });
}
