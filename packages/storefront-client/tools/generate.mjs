// Generated-file emitter for the storefront OpenAPI document.
// Usage: node tools/generate.mjs --write | --check
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { emitClientDts, emitClientMjs, emitTypes } from './lib/client.mjs';
import { emitReference } from './lib/reference.mjs';
import { lintSpec, loadSpec } from './lib/spec.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const REPO_ROOT = path.resolve(ROOT, '../..');

export function generate(doc) {
  const problems = lintSpec(doc);
  if (problems.length > 0) {
    const error = new Error(`lint failed:\n${problems.join('\n')}`);
    error.problems = problems;
    throw error;
  }
  return {
    'src/generated/types.d.ts': emitTypes(doc),
    'src/generated/client.mjs': emitClientMjs(doc),
    'src/generated/client.d.ts': emitClientDts(doc),
    'docs/api-reference.md': emitReference(doc),
  };
}

function loadDoc() {
  const resolved = import.meta.resolve('#contracts/openapi/storefront.openapi.json');
  return loadSpec(resolved);
}

function writeMap(files) {
  for (const [rel, contents] of Object.entries(files)) {
    const full = rel.startsWith('docs/') ? path.join(REPO_ROOT, rel) : path.join(ROOT, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, contents);
  }
}

function checkMap(files) {
  const problems = [];
  for (const [rel, contents] of Object.entries(files)) {
    const full = rel.startsWith('docs/') ? path.join(REPO_ROOT, rel) : path.join(ROOT, rel);
    if (!fs.existsSync(full)) {
      problems.push(`${rel}: missing`);
      continue;
    }
    const current = fs.readFileSync(full, 'utf8');
    if (current !== contents) problems.push(`${rel}: stale`);
  }
  return problems;
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const doc = loadDoc();
  let files;
  try {
    files = generate(doc);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  if (process.argv.includes('--write')) {
    writeMap(files);
    console.log(`wrote ${Object.keys(files).length} generated files`);
  } else if (process.argv.includes('--check')) {
    const problems = checkMap(files);
    for (const problem of problems) console.error(problem);
    if (problems.length > 0) process.exit(1);
    console.log('generated files match the storefront OpenAPI document');
  } else {
    console.error('usage: node tools/generate.mjs --write | --check');
    process.exit(2);
  }
}
