import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const DENY = [
  'sharp',
  'jimp',
  'canvas',
  '@napi-rs/canvas',
  'gm',
  'imagemagick',
  'pngjs',
  'jpeg-js',
  'upng-js',
  'pica',
  'image-size',
] as const;

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');

function packageFiles(): string[] {
  const packagesDir = path.join(repoRoot, 'packages');
  const files = [path.join(repoRoot, 'package.json'), path.join(repoRoot, 'plugins/media/package.json')];
  for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(packagesDir, entry.name, 'package.json');
    if (fs.existsSync(candidate)) files.push(candidate);
  }
  return files;
}

test('core packages and the media plugin list no image processing libraries', () => {
  const found: string[] = [];
  for (const file of packageFiles()) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies'] as const) {
      const block = raw[field];
      if (block === null || typeof block !== 'object' || Array.isArray(block)) continue;
      for (const name of DENY) {
        if (Object.hasOwn(block, name)) {
          found.push(`${path.relative(repoRoot, file)} ${field} lists ${name}`);
        }
      }
    }
  }
  assert.equal(
    found.length,
    0,
    `image libraries are not allowed in core or the media plugin (${DENY.join(', ')}); found: ${found.join('; ')}`,
  );
});
