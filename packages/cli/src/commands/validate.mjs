import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { BUNDLE_FILES, verifyBundle } from '../lib/bundle.mjs';
import { checkPlugin, scanBundle } from '../lib/check.mjs';
import { readManifest } from '../lib/inspect.mjs';
import { report } from '../lib/report.mjs';

// A published bundle folder: integrity, manifest, SDK range and scan of the shipped file.
function checkBundleFolder(dir) {
  const verified = verifyBundle(dir);
  const read = readManifest(dir);
  const errors = [...new Set([...verified.problems, ...read.errors])];
  const warnings = [];
  const file = path.join(dir, BUNDLE_FILES.bundle);
  if (read.manifest && fs.existsSync(file)) {
    const scanned = scanBundle({ name: read.name, manifest: read.manifest, bundleText: fs.readFileSync(file, 'utf8') });
    errors.push(...scanned.errors);
    warnings.push(...scanned.warnings);
  }
  return { name: read.name, errors, warnings };
}

export async function validate(argv, ctx) {
  const { positionals } = parseArgs({ args: argv, allowPositionals: true, options: {} });
  const dir = path.resolve(ctx.cwd, positionals[0] ?? '.');
  const result = fs.existsSync(path.join(dir, BUNDLE_FILES.entry)) ? checkBundleFolder(dir) : await checkPlugin(dir);
  report(ctx, result);
  if (result.errors.length > 0) {
    ctx.err(`${result.name}: ${result.errors.length} problem(s), not valid`);
    return 1;
  }
  ctx.out(`${result.name}: valid (${result.warnings.length} warning(s))`);
  return 0;
}
