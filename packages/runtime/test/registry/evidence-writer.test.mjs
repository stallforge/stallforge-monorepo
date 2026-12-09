import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkEvidence } from './support/check-evidence.mjs';
import { changedPaths, snapshotTree, writeEvidence } from './support/evidence-writer.mjs';
import { createChildProbe, createWriteProbe } from './support/write-probe.mjs';

function tempFolder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evidence-writer-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('writes nothing and returns false when no folder is given', (t) => {
  const dir = tempFolder(t);
  const saved = process.env.EVIDENCE_DIR;
  delete process.env.EVIDENCE_DIR;
  t.after(() => {
    if (saved !== undefined) process.env.EVIDENCE_DIR = saved;
  });
  assert.equal(writeEvidence('11', { happy: [] }), false);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('writes valid JSON with the agreed keys into a folder', (t) => {
  const dir = path.join(tempFolder(t), 'nested');
  assert.equal(writeEvidence('11', { happy: [{ step: 'a', passed: true }] }, dir), true);
  const parsed = JSON.parse(fs.readFileSync(path.join(dir, 'spike-11.json'), 'utf8'));
  assert.equal(parsed.format, 1);
  assert.equal(parsed.spike, '11');
  assert.equal(parsed.producer, 'install flow test');
  assert.ok(Date.parse(parsed.produced_at) <= Date.now());
  assert.deepEqual(parsed.happy, [{ step: 'a', passed: true }]);
});

test('refuses a string over 80 characters without throwing', (t) => {
  const dir = tempFolder(t);
  assert.equal(writeEvidence('11', { note: 'x'.repeat(81) }, dir), false);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('refuses a string that holds an address without throwing', (t) => {
  const dir = tempFolder(t);
  assert.equal(writeEvidence('11', { note: 'https://registry.example.test' }, dir), false);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('snapshot diff counts added, changed and removed files', (t) => {
  const dir = tempFolder(t);
  fs.writeFileSync(path.join(dir, 'a'), '1');
  fs.writeFileSync(path.join(dir, 'b'), '2');
  const before = snapshotTree(dir);
  fs.writeFileSync(path.join(dir, 'a'), 'changed');
  fs.writeFileSync(path.join(dir, 'c'), '3');
  fs.rmSync(path.join(dir, 'b'));
  assert.equal(changedPaths(before, snapshotTree(dir)), 3);
  assert.equal(changedPaths(before, before), 0);
});

test('write probe counts writes under its roots only and restores every patch', (t) => {
  const dir = tempFolder(t);
  const outside = tempFolder(t);
  const original = fs.writeFileSync;
  const probe = createWriteProbe({ roots: [dir] });
  t.after(() => probe.stop());
  probe.start();
  fs.writeFileSync(path.join(outside, 'x'), '1');
  assert.equal(probe.count(), 0);
  fs.writeFileSync(path.join(dir, 'y'), '1');
  assert.equal(probe.count(), 1);
  probe.reset();
  assert.equal(probe.count(), 0);
  probe.stop();
  assert.equal(fs.writeFileSync, original);
});

test('child probe counts process starts and restores', async () => {
  const childProcess = await import('node:child_process');
  const original = childProcess.default.execFileSync;
  const probe = createChildProbe();
  probe.start();
  try {
    childProcess.default.execFileSync(process.execPath, ['-e', '0']);
    assert.equal(probe.count(), 1);
  } finally {
    probe.stop();
  }
  assert.equal(childProcess.default.execFileSync, original);
});

const GOOD = () => ({
  format: 1,
  spike: '11',
  produced_at: '2020-01-01T00:00:00.000Z',
  producer: 'install flow test',
  happy: Array.from({ length: 7 }, (_, i) => ({ step: `step_${i}`, passed: true })),
  refusals: Array.from({ length: 7 }, (_, i) => ({
    case: `case_${i}`,
    refused: true,
    files_written: 0,
    changed_bytes: i < 3,
  })),
  writes_before_verify: 0,
  install_scripts_run: 0,
  detach: { data_kept: true },
  revocation: { critical_auto_disabled: true },
  install_ms: 10,
  bundle_kb: 1.5,
});

function checkBody(t, body) {
  const file = path.join(tempFolder(t), 'spike-11.json');
  fs.writeFileSync(file, JSON.stringify(body));
  return () => checkEvidence(file);
}

test('check-evidence accepts a good file', (t) => {
  assert.equal(checkBody(t, GOOD())(), true);
});

const DEFECTS = {
  'an extra key': (b) => {
    b.extra = 1;
  },
  'too few happy steps': (b) => {
    b.happy.pop();
  },
  'too few refusals': (b) => {
    b.refusals.length = 6;
  },
  'too few changed-byte refusals': (b) => {
    for (const row of b.refusals) row.changed_bytes = false;
  },
  'a repeated case name': (b) => {
    b.refusals[1].case = b.refusals[0].case;
  },
  'a produced_at in the future': (b) => {
    b.produced_at = '2999-01-01T00:00:00.000Z';
  },
  'an address in a string': (b) => {
    b.producer = 'https://registry.example.test';
  },
  'a string over 80 characters': (b) => {
    b.producer = 'x'.repeat(81);
  },
  'a count that is not a number': (b) => {
    b.install_ms = '10';
  },
};
for (const [name, mutate] of Object.entries(DEFECTS)) {
  test(`check-evidence rejects ${name}`, (t) => {
    const body = GOOD();
    mutate(body);
    assert.throws(checkBody(t, body));
  });
}

test('check-evidence rejects a missing file with a plain message', () => {
  assert.throws(() => checkEvidence(path.join(os.tmpdir(), 'no-such-evidence.json')), /missing or is not JSON/);
});
