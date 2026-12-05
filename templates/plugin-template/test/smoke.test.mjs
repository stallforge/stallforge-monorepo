import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRun } from '../../../scripts/lib/test-resources.mjs';

test('workspace wiring: the package manifest is readable and scoped', async () => {
  const run = createRun({ name: 'smoke' });
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    run.log('info', 'checking the package name', { name: pkg.name });
    assert.match(pkg.name, /^@stallforge\/[a-z0-9-]+$/);
  } finally {
    await run.cleanupAll();
    run.summary();
    run.leakCheck();
  }
});
