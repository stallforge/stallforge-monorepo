import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { findUnpinned, listWorkspaceManifests } from '../check-pins.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('findUnpinned reports caret ranges and allows workspace aliases', () => {
  const problems = findUnpinned(
    {
      name: '@example/pkg',
      dependencies: {
        left: '1.2.3',
        bad: '^1.2.3',
        also: 'latest',
        star: '*',
        tilde: '~2.0.0',
        local: 'workspace:*',
        fileDep: 'file:../other',
        npmAlias: 'npm:left@1.2.3',
      },
    },
    'packages/sample/package.json',
  );
  assert.deepEqual(
    problems.sort(),
    [
      'packages/sample/package.json: bad is not an exact version: ^1.2.3',
      'packages/sample/package.json: also is not an exact version: latest',
      'packages/sample/package.json: star is not an exact version: *',
      'packages/sample/package.json: tilde is not an exact version: ~2.0.0',
    ].sort(),
  );
});

test('listWorkspaceManifests covers packages plugins and templates', () => {
  const manifests = listWorkspaceManifests(repoRoot);
  const labels = manifests.map((item) => item.label).sort();
  assert.ok(labels.includes('package.json'));
  assert.ok(labels.some((label) => label.startsWith('packages/')));
  assert.ok(labels.some((label) => label.startsWith('plugins/')));
  assert.ok(labels.some((label) => label.startsWith('templates/')));
  assert.ok(labels.includes('docs/package.json'));
});
