import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

/**
 * @param {string} filePath
 * @returns {number}
 */
function gzipSize(filePath) {
  return gzipSync(readFileSync(filePath)).length;
}

/**
 * @param {string} dir
 * @param {(name: string) => boolean} predicate
 */
function findFile(dir, predicate) {
  if (!existsSync(dir)) return null;
  for (const name of readdirSync(dir)) {
    if (predicate(name)) return path.join(dir, name);
  }
  return null;
}

/**
 * @param {string} distDir
 */
export function measure(distDir) {
  const assets = path.join(distDir, 'assets');
  const vendor = path.join(distDir, 'vendor');
  const shell = findFile(assets, (name) => name.startsWith('index.') && name.endsWith('.js'));
  const css = findFile(assets, (name) => name.startsWith('index.') && name.endsWith('.css'));
  const react = findFile(vendor, (name) => /^react\.[0-9a-f]+\.js$/i.test(name));
  if (shell === null || css === null || react === null) {
    throw new Error('dist is missing shell, css, or vendor react; run the admin build first');
  }
  return {
    shell_js_gzip: gzipSize(shell),
    vendor_react_gzip: gzipSize(react),
    css_gzip: gzipSize(css),
  };
}

/**
 * @param {number} value
 */
export function budgetCeiling(value) {
  return Math.ceil((value * 1.15) / 100) * 100;
}

/**
 * @param {Record<string, number>} measured
 * @param {Record<string, number>} budgets
 * @returns {string[]}
 */
export function check(measured, budgets) {
  /** @type {string[]} */
  const over = [];
  for (const [key, limit] of Object.entries(budgets)) {
    const actual = measured[key];
    if (typeof actual !== 'number') {
      over.push(`${key}: missing measured value`);
      continue;
    }
    if (actual > limit) over.push(`${key}: ${actual} bytes gzip exceeds budget ${limit}`);
  }
  return over;
}

function main(argv = process.argv.slice(2)) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(here, '..');
  const distDir = path.join(root, 'dist');
  const budgetsPath = path.join(root, 'budgets.json');

  if (argv.includes('--measure')) {
    const measured = measure(distDir);
    const budgets = Object.fromEntries(Object.entries(measured).map(([key, value]) => [key, budgetCeiling(value)]));
    writeFileSync(budgetsPath, `${JSON.stringify(budgets, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify({ measured, budgets }, null, 2)}\n`);
    return;
  }

  if (argv.includes('--check')) {
    const budgets = JSON.parse(readFileSync(budgetsPath, 'utf8'));
    const measured = measure(distDir);
    const over = check(measured, budgets);
    if (over.length > 0) {
      process.stderr.write(`${over.join('\n')}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write('budgets ok\n');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
