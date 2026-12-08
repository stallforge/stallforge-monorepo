import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { brand } from '../src/brand/index.mjs';
import { DEFAULT_REGISTRY_URL } from '../src/brand/registry.mjs';

const monorepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('DEFAULT_REGISTRY_URL is https, ends with /registry/, and uses the brand slug', () => {
  assert.ok(DEFAULT_REGISTRY_URL.startsWith('https://'));
  assert.ok(DEFAULT_REGISTRY_URL.endsWith('/registry/'));
  assert.equal(DEFAULT_REGISTRY_URL.includes('?'), false);
  assert.equal(DEFAULT_REGISTRY_URL, `https://${brand.slug}.github.io/registry/`);
});

test('github.io appears only in the brand registry module under runtime and cli source', () => {
  const hits = [];
  for (const rel of ['packages/runtime/src', 'packages/cli/src']) {
    const root = path.join(monorepoRoot, rel);
    if (!fs.existsSync(root)) continue;
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(mjs|cjs|js|ts|tsx)$/.test(entry.name)) {
          const text = fs.readFileSync(full, 'utf8');
          if (text.includes('github.io')) hits.push(path.relative(monorepoRoot, full));
        }
      }
    };
    walk(root);
  }
  assert.deepEqual(hits, []);
  const brandFile = fs.readFileSync(path.join(monorepoRoot, 'packages/contracts/src/brand/registry.mjs'), 'utf8');
  assert.ok(brandFile.includes('github.io'));
});
