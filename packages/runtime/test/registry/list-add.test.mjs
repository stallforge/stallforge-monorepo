import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { addPluginListEntry, updatePluginList } from '../../src/loader/list.mjs';
import { tempDir } from '../kernel/helpers.mjs';

test('addPluginListEntry adds an entry atomically', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'plugins.json');
  fs.writeFileSync(file, '[]\n');
  assert.equal(addPluginListEntry(file, { name: 'alpha', dir: 'alpha-1.0.0', enabled: true, trust: 'reviewed' }), true);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(raw, [{ name: 'alpha', dir: 'alpha-1.0.0', enabled: true, trust: 'reviewed' }]);
});

test('addPluginListEntry refuses a duplicate name and leaves the file intact', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'plugins.json');
  const before = [{ name: 'alpha', dir: 'alpha', enabled: true, trust: 'reviewed' }];
  fs.writeFileSync(file, `${JSON.stringify(before, null, 2)}\n`);
  assert.throws(
    () => addPluginListEntry(file, { name: 'alpha', dir: 'alpha-2', enabled: true, trust: 'reviewed' }),
    /already in the list/,
  );
  assert.equal(fs.readFileSync(file, 'utf8'), `${JSON.stringify(before, null, 2)}\n`);
});

test('addPluginListEntry refuses a bad trust value and leaves the file intact', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'plugins.json');
  fs.writeFileSync(file, '[]\n');
  assert.throws(
    () => addPluginListEntry(file, { name: 'alpha', dir: 'alpha', enabled: true, trust: 'trusted' }),
    /malformed/,
  );
  assert.equal(fs.readFileSync(file, 'utf8'), '[]\n');
});

test('updatePluginList still removes an entry', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'plugins.json');
  fs.writeFileSync(
    file,
    `${JSON.stringify([{ name: 'alpha', dir: 'alpha', enabled: true, trust: 'reviewed' }], null, 2)}\n`,
  );
  assert.equal(updatePluginList(file, 'alpha', null), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), []);
});
