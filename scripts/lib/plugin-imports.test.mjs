import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { brand } from '@stallforge/contracts/brand';
import { findPluginImportViolations } from './plugin-imports.mjs';
import { createRun } from './test-resources.mjs';

const sdk = `${brand.packageScope}/plugin-sdk`;
const contracts = `${brand.packageScope}/contracts`;

test('plugin sources may import the SDK and relatives; contracts and node: are violations', () => {
  const run = createRun({ name: 'plugin-imports' });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), run.namePrefix));
  run.register({
    kind: 'tempdir',
    id: 'root',
    name: root,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  });
  test.after(async () => {
    await run.cleanupAll();
    run.summary();
    run.leakCheck();
  });

  const pluginSrc = path.join(root, 'plugins', 'sample', 'src');
  fs.mkdirSync(pluginSrc, { recursive: true });
  fs.writeFileSync(path.join(pluginSrc, 'util.mjs'), 'export const x = 1;\n');
  fs.writeFileSync(
    path.join(pluginSrc, 'index.mjs'),
    `
import fs from 'node:fs';
import { x } from './util.mjs';
import { createFacade } from '${sdk}';
import { money } from '${sdk}/money';
import type { Plain } from '#sdk';
import { createTestkitAdapter } from '#sdk/conformance';
import slots from '${contracts}/slots.json' with { type: 'json' };
export default { activate() { return [fs, x, createFacade, money, slots, createTestkitAdapter]; } };
`,
  );

  // Skipped profile: database-postgres may import freely for this check.
  const pgSrc = path.join(root, 'plugins', 'database-postgres', 'src');
  fs.mkdirSync(pgSrc, { recursive: true });
  fs.writeFileSync(path.join(pgSrc, 'index.mjs'), `import pg from 'pg';\nexport default pg;\n`);

  const violations = findPluginImportViolations(root);
  const specs = violations.map((item) => item.specifier).sort();
  assert.deepEqual(specs, ['node:fs', `${contracts}/slots.json`].sort());
  assert.equal(violations.length, 2);
  assert.ok(violations.every((item) => item.file.includes('plugins/sample/src/')));
});
