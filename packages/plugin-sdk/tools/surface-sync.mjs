// Copies the SDK entries into public-surface.json of the contracts package, or checks that they are there.
// Usage: node tools/surface-sync.mjs --write | --check
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SDK_SURFACE } from '../src/surface.mjs';

export const sdkEntries = () =>
  SDK_SURFACE.map((item) => ({
    ...item,
    signature_hash: crypto.createHash('sha256').update(item.signature).digest('hex'),
  }));

export function surfacePath() {
  return fileURLToPath(import.meta.resolve('#contracts/public-surface.json'));
}

export function mergeSdkEntries(surface) {
  const others = surface.entries.filter((entry) => !entry.id.startsWith('sdk:'));
  return { ...surface, entries: [...others, ...sdkEntries()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
}

export function sdkDifferences(surface) {
  const listed = new Map(
    surface.entries.filter((entry) => entry.id.startsWith('sdk:')).map((entry) => [entry.id, entry]),
  );
  const problems = [];
  for (const item of sdkEntries()) {
    const found = listed.get(item.id);
    if (!found) problems.push(`${item.id}: not listed`);
    else if (found.signature_hash !== item.signature_hash || found.stability !== item.stability)
      problems.push(`${item.id}: differs`);
  }
  for (const id of listed.keys())
    if (!sdkEntries().some((item) => item.id === id)) problems.push(`${id}: listed but not in the SDK`);
  return problems;
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const file = surfacePath();
  const surface = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (process.argv.includes('--write')) {
    fs.writeFileSync(file, `${JSON.stringify(mergeSdkEntries(surface), null, 2)}\n`);
    console.log(`sdk entries written to ${file}`);
  } else {
    const problems = sdkDifferences(surface);
    for (const problem of problems) console.error(problem);
    if (problems.length > 0) process.exit(1);
    console.log('the SDK entries in public-surface.json are current');
  }
}
