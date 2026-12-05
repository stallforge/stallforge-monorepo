import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { brand } from '../../../packages/contracts/src/brand/index.mjs';
import { createRun } from '../../../scripts/lib/test-resources.mjs';

test('workspace wiring: the package manifest is readable and scoped', async () => {
  const run = createRun({ name: 'smoke' });
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    run.log('info', 'checking the package name', { name: pkg.name });
    assert.ok(pkg.name.startsWith(`${brand.packageScope}/`));
  } finally {
    await run.cleanupAll();
    run.summary();
    run.leakCheck();
  }
});
