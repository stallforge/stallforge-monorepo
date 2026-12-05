import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkVersionRule, diffSurfaces, migrationNote, readSurface, sha256Text } from '../tools/lib/surface.mjs';
import { checkFileEntries, fileEntries, listContractFiles } from '../tools/surface-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const diffTool = path.join(root, 'tools/surface-diff.mjs');
const entry = (id, text, stability = 'stable') => ({
  id,
  kind: 'method',
  signature: text,
  signature_hash: sha256Text(text),
  stability,
});
const surface = (version, ...entries) => ({ format: 1, version, entries });
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'surface-'));
const run = (...args) => spawnSync('node', [diffTool, ...args], { encoding: 'utf8' });

test('removing, renaming, changing or downgrading a stable entry is breaking', () => {
  const old = surface('0.1.0', entry('a', 'one'), entry('b', 'two'), entry('c', 'three'), entry('d', 'four'));
  const next = surface('0.2.0', entry('a2', 'one'), entry('b', 'changed'), {
    ...entry('c', 'three'),
    stability: 'experimental',
  });
  const { breaking } = diffSurfaces(old, next);
  assert.deepEqual(breaking.map((item) => `${item.id}:${item.reason}`).sort(), [
    'a:removed',
    'b:changed',
    'c:no longer stable',
    'd:removed',
  ]);
});

test('changing or removing an experimental entry and adding any entry is not breaking', () => {
  const old = surface(
    '0.1.0',
    entry('a', 'one', 'experimental'),
    entry('b', 'two', 'experimental'),
    entry('s', 'same'),
  );
  const next = surface('0.1.0', entry('a', 'changed', 'experimental'), entry('s', 'same'), entry('new', 'added'));
  const result = diffSurfaces(old, next);
  assert.deepEqual(result.breaking, []);
  assert.deepEqual(result.experimental.map((item) => item.id).sort(), ['a', 'b']);
  assert.deepEqual(result.added, ['new']);
});

const logWith = (version, note) =>
  `# Changelog\n\n## Unreleased\n\n## ${version}\n\n### Added\n\n### Migration notes\n\n${note}\n\n### Fixed\n`;

test('version rule: breaking needs a major bump, or before 1.0 a minor bump with a real migration note', () => {
  const breaking = [{ id: 'a', reason: 'changed' }];
  const rule = (oldVersion, newVersion, changelog) => checkVersionRule({ breaking, oldVersion, newVersion, changelog });
  assert.equal(rule('0.1.0', '0.1.0', '').ok, false);
  assert.equal(rule('0.1.0', '0.1.1', '').ok, false);
  assert.equal(rule('0.1.0', '0.2.0', '').ok, false);
  assert.equal(rule('0.1.0', '0.2.0', logWith('0.2.0', 'Rename the field name to title in every manifest.')).ok, true);
  assert.equal(
    rule('0.1.0', '0.2.0', logWith('0.2.0', 'For every change that breaks a stable entry: what changed.')).ok,
    false,
  );
  assert.equal(rule('0.1.0', '0.2.0', logWith('0.3.0', 'Rename the field name to title in every manifest.')).ok, false);
  assert.equal(rule('0.1.0', '1.0.0', '').ok, true);
  assert.equal(rule('1.2.0', '1.3.0', logWith('1.3.0', 'Rename the field name to title in every manifest.')).ok, false);
  assert.equal(rule('1.2.0', '2.0.0', '').ok, true);
  assert.equal(checkVersionRule({ breaking: [], oldVersion: '0.1.0', newVersion: '0.1.0' }).ok, true);
});

test('migrationNote finds the note under the right version heading only', () => {
  assert.equal(
    migrationNote(logWith('0.2.0', 'Rename the field name to title in every manifest.'), '0.2.0'),
    'Rename the field name to title in every manifest.',
  );
  assert.equal(migrationNote(logWith('0.2.0', 'Rename the field name to title in every manifest.'), '0.2.1'), null);
});

function surfaceFiles(dir, old, next, log) {
  const files = {
    old: path.join(dir, 'old.json'),
    next: path.join(dir, 'new.json'),
    log: path.join(dir, 'CHANGELOG.md'),
  };
  fs.writeFileSync(files.old, JSON.stringify(old));
  fs.writeFileSync(files.next, JSON.stringify(next));
  fs.writeFileSync(files.log, log);
  return files;
}

test('the command fails a build that changes a stable entry and passes when the change is only experimental', () => {
  const dir = scratch();
  const old = surface('0.1.0', entry('sdk:data.get', 'get(input): Row'), entry('sdk:export.x', 'x()', 'experimental'));
  const broken = surface(
    '0.1.0',
    entry('sdk:data.get', 'get(input, extra): Row'),
    entry('sdk:export.x', 'x()', 'experimental'),
  );
  const files = surfaceFiles(dir, old, broken, '# Changelog\n');
  const fail = run('--old', files.old, '--new', files.next, '--changelog', files.log);
  assert.equal(fail.status, 1);
  assert.match(fail.stdout, /breaking: sdk:data\.get \(changed\)/);
  const relaxed = surfaceFiles(
    dir,
    old,
    surface('0.1.0', entry('sdk:data.get', 'get(input): Row'), entry('sdk:export.x', 'x(changed)', 'experimental')),
    '',
  );
  assert.equal(run('--old', relaxed.old, '--new', relaxed.next).status, 0);
});

test('the command passes a breaking change with a minor bump and a migration note', () => {
  const dir = scratch();
  const old = surface('0.1.0', entry('a', 'one'));
  const files = surfaceFiles(
    dir,
    old,
    surface('0.2.0', entry('a', 'two')),
    logWith('0.2.0', 'Update every call of a to the new form.'),
  );
  assert.equal(run('--old', files.old, '--new', files.next, '--changelog', files.log).status, 0);
});

test('against the real list: changing one stable hash fails, the unchanged list passes', () => {
  const real = readSurface(path.join(root, 'public-surface.json'));
  const stable = real.entries.find((item) => item.stability === 'stable');
  assert.ok(stable, 'the real list has at least one stable entry');
  const mutated = structuredClone(real);
  mutated.entries.find((item) => item.id === stable.id).signature_hash = sha256Text('changed');
  const dir = scratch();
  const bad = surfaceFiles(dir, real, mutated, '');
  assert.equal(run('--old', bad.old, '--new', bad.next).status, 1);
  const same = surfaceFiles(dir, real, real, '');
  assert.equal(run('--old', same.old, '--new', same.next).status, 0);
});

const dropFirstListItem = (parsed) => {
  const key = Object.keys(parsed).find((name) => Array.isArray(parsed[name]) && parsed[name].length > 0);
  assert.ok(key, 'the file has a list to remove an item from');
  return { ...parsed, [key]: parsed[key].slice(1) };
};

for (const name of ['error-codes.json', 'event-catalog.json']) {
  test(`removing an item from ${name} fails the diff, because the closed list is stable`, () => {
    const real = readSurface(path.join(root, 'public-surface.json'));
    assert.equal(real.entries.find((item) => item.id === `file:${name}`)?.stability, 'stable');
    const dir = scratch();
    fs.writeFileSync(
      path.join(dir, name),
      JSON.stringify(dropFirstListItem(JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'))), null, 2),
    );
    const [changed] = fileEntries(dir);
    assert.equal(changed.id, `file:${name}`);
    assert.notEqual(changed.signature_hash, real.entries.find((item) => item.id === changed.id).signature_hash);
    const next = structuredClone(real);
    next.entries = next.entries.map((item) => (item.id === changed.id ? changed : item));
    const files = surfaceFiles(dir, real, next, '');
    const result = run('--old', files.old, '--new', files.next, '--changelog', files.log);
    assert.equal(result.status, 1);
    assert.match(result.stdout, new RegExp(`breaking: file:${name.replace('.', '\\.')} \\(changed\\)`));
  });
}

test('with git: a stable change since the release tag fails, and no tag means not run', () => {
  const dir = scratch();
  const git = (...args) =>
    spawnSync(
      'git',
      [
        '-C',
        dir,
        '-c',
        'user.name=Test Person',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'tag.gpgsign=false',
        ...args,
      ],
      { encoding: 'utf8' },
    );
  assert.equal(git('init', '-b', 'main').status, 0);
  fs.writeFileSync(path.join(dir, 'public-surface.json'), JSON.stringify(surface('0.1.0', entry('a', 'one'))));
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '# Changelog\n');
  assert.equal(git('add', '.').status, 0);
  assert.equal(git('commit', '-m', 'chore: first').status, 0);
  const none = run('--root', dir, '--base', 'auto');
  assert.equal(none.status, 0);
  assert.match(none.stdout, /not run: there is no release to compare with/);
  assert.equal(git('tag', 'v0.1.0').status, 0);
  fs.writeFileSync(path.join(dir, 'public-surface.json'), JSON.stringify(surface('0.1.0', entry('a', 'two'))));
  const bad = run('--root', dir, '--base', 'auto');
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /breaking: a \(changed\)/);
  fs.writeFileSync(path.join(dir, 'public-surface.json'), JSON.stringify(surface('0.1.0', entry('a', 'one'))));
  assert.equal(run('--root', dir, '--base', 'v0.1.0').status, 0);
  assert.equal(run('--root', dir, '--base', 'no-such-ref').status, 0);
});

test('a command with no input is a usage error', () => {
  assert.equal(run().status, 2);
});

test('the real list names every contract file with its current hash and carries the package version', () => {
  const real = readSurface(path.join(root, 'public-surface.json'));
  assert.deepEqual(checkFileEntries(root, real), []);
  assert.equal(real.version, JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version);
  assert.ok(
    real.entries.some((item) => item.id === 'file:schemas/plugin-manifest.schema.json' && item.stability === 'stable'),
  );
  assert.ok(real.entries.some((item) => item.id === 'file:slots.json' && item.stability === 'experimental'));
  const ids = real.entries.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('negative control: an edited or an unlisted contract file is found', () => {
  const dir = scratch();
  fs.mkdirSync(path.join(dir, 'schemas'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'schemas/money.schema.json'), '{}');
  fs.writeFileSync(path.join(dir, 'slots.json'), '{}');
  const listed = {
    entries: [
      {
        id: 'file:schemas/money.schema.json',
        kind: 'contract-file',
        path: 'schemas/money.schema.json',
        signature_hash: sha256Text('{}'),
        stability: 'stable',
      },
    ],
  };
  assert.deepEqual(listContractFiles(dir), ['schemas/money.schema.json', 'slots.json']);
  assert.deepEqual(checkFileEntries(dir, listed), ['slots.json: not listed in public-surface.json']);
  fs.writeFileSync(path.join(dir, 'schemas/money.schema.json'), '{"changed":true}');
  const problems = checkFileEntries(dir, listed);
  assert.ok(problems.includes('schemas/money.schema.json: listed hash is out of date'));
  assert.ok(problems.includes('slots.json: not listed in public-surface.json'));
});
