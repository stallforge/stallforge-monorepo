import assert from 'node:assert/strict';
import test from 'node:test';
import { scanAdminBoundary } from '../tools/api-boundary.mjs';

test('scanAdminBoundary reports a seeded forbidden node import', () => {
  const findings = scanAdminBoundary({
    'src/bad.ts': `import fs from 'node:fs';\nexport const x = fs;\n`,
  });
  assert.ok(findings.some((line) => /node:fs/.test(line) && /src\/bad\.ts/.test(line)));
});

test('scanAdminBoundary reports fetch outside the api and config clients', () => {
  const findings = scanAdminBoundary({
    'src/page.ts': `export function load() { return fetch('/api/x'); }\n`,
  });
  assert.ok(findings.some((line) => /fetch\(/.test(line) && /src\/page\.ts/.test(line)));
});

test('scanAdminBoundary allows fetch in api and config modules', () => {
  const findings = scanAdminBoundary({
    'src/lib/api.ts': `export const call = (f = fetch) => f('/x');\n`,
    'src/lib/config.ts': `export const load = (f = fetch) => f('config.json');\n`,
  });
  assert.equal(findings.length, 0);
});

test('scanAdminBoundary reports imports that leave the admin package', () => {
  const findings = scanAdminBoundary({
    'src/leak.ts': `import { createKernel } from '../../../runtime/src/kernel/assemble.mjs';\n`,
  });
  assert.ok(findings.some((line) => /leaves packages\/admin|relative path/.test(line)));
});
