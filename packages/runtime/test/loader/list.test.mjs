import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { readPluginList, TRUST_VALUES, updatePluginList } from '../../src/loader/list.mjs';

describe('plugin list', () => {
  let root;
  let pluginsDir;
  let imageDir;
  let file;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'list-test-'));
    pluginsDir = path.join(root, 'plugins');
    imageDir = path.join(root, 'image');
    fs.mkdirSync(pluginsDir);
    fs.mkdirSync(imageDir);
    file = path.join(root, 'plugins.json');
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (value) => fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  const item = (over = {}) => ({ name: 'alpha', dir: 'alpha', enabled: true, trust: 'reviewed', ...over });
  const read = () => readPluginList(file, { pluginsDir, imageDir });

  it('treats a missing file as an empty list and knows the trust values', () => {
    assert.deepEqual(read(), { entries: [], problems: [], fatal: false });
    assert.deepEqual([...TRUST_VALUES], ['official', 'reviewed', 'unreviewed']);
  });

  it('resolves entries inside the plugins folder and the image folder and records the source', () => {
    write([item(), item({ name: 'core', dir: path.join(imageDir, 'core'), trust: 'official' })]);
    const { entries, problems } = read();
    assert.deepEqual(problems, []);
    assert.deepEqual(
      entries.map((entry) => [entry.name, entry.source, entry.dir]),
      [
        ['alpha', 'data', path.join(pluginsDir, 'alpha')],
        ['core', 'image', path.join(imageDir, 'core')],
      ],
    );
  });

  for (const [label, entry, pattern] of [
    ['an unknown key', item({ extra: 1 }), /plugin alpha: unknown keys extra/],
    ['a bad name', item({ name: 'Bad Name' }), /plugin list entry 0: name must match/],
    ['a bad enabled value', item({ enabled: 'yes' }), /enabled must be/],
    ['an unknown trust value', item({ trust: 'gold' }), /trust must be/],
    ['a folder outside the plugins folder', item({ dir: '../outside' }), /inside the plugins folder/],
    ['an absolute folder elsewhere', item({ dir: '/etc' }), /inside the plugins folder/],
    ['the plugins folder itself', item({ dir: '.' }), /inside the plugins folder/],
  ]) {
    it(`reports ${label} and leaves the entry out`, () => {
      write([entry]);
      const { entries, problems } = read();
      assert.equal(entries.length, 0);
      assert.match(problems[0].message, pattern);
    });
  }

  it('reports a duplicate name once and keeps the first entry', () => {
    write([item(), item({ dir: 'beta' })]);
    const { entries, problems } = read();
    assert.deepEqual([entries.length, problems.length], [1, 1]);
    assert.match(problems[0].message, /listed twice/);
  });

  it('treats a list that cannot be read as fatal', () => {
    write('not json');
    assert.equal(read().fatal, true);
    write({ plugins: [] });
    assert.match(read().problems[0].message, /JSON array/);
    assert.equal(read().fatal, true);
  });

  it('refuses a folder that leaves the plugins folder through a symbolic link', () => {
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(pluginsDir, 'evil'));
    write([item({ name: 'evil', dir: 'evil' })]);
    const { entries, problems } = read();
    assert.deepEqual([entries.length, problems.length], [0, 1]);
  });

  it('changes and removes entries atomically, keeps unrelated raw entries and leaves no temporary file', () => {
    write([item(), { name: 'Bad Name' }, item({ name: 'beta', dir: 'beta' })]);
    assert.equal(updatePluginList(file, 'alpha', { enabled: false }), true);
    assert.equal(updatePluginList(file, 'beta', null), true);
    assert.equal(updatePluginList(file, 'ghost', null), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [item({ enabled: false }), { name: 'Bad Name' }]);
    assert.deepEqual(
      fs.readdirSync(root).filter((name) => name.endsWith('.tmp')),
      [],
    );
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  });
});
