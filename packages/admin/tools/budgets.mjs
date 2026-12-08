// Size budgets: measure the built admin in gzip bytes, derive limits from a measurement, and fail on an overrun or on a
// page chunk that has no budget. Node built-ins only.
//   node tools/budgets.mjs --measure   writes budgets.json from the current dist (measured plus 10 percent, next kilobyte)
//   node tools/budgets.mjs --check     reads budgets.json and dist, prints every overrun, exits 1 on any
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { MODULE_BYTES } from '../../contracts/src/admin/limits.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

export const gzipBytes = (file) => gzipSync(readFileSync(file), { level: 9 }).length;

/** Measured bytes plus 10 percent, rounded up to the next whole kilobyte (1024 bytes). */
export const withMargin = (bytes) => Math.ceil((bytes * 1.1) / 1024) * 1024;

/**
 * Every file a manifest entry needs, following static imports, minus the files in `exclude`. A dynamic import is not
 * followed: it is its own budget line. Returns file names relative to the dist folder.
 */
export function closure(manifest, key, exclude = new Set()) {
  const files = new Set();
  const seen = new Set();
  const visit = (k) => {
    if (seen.has(k) || manifest[k] === undefined) return;
    seen.add(k);
    const chunk = manifest[k];
    if (!exclude.has(chunk.file)) files.add(chunk.file);
    for (const css of chunk.css ?? []) if (!exclude.has(css)) files.add(css);
    for (const next of chunk.imports ?? []) visit(next);
  };
  visit(key);
  return files;
}

/** Splits the manifest into the initial-load files and one set of files per lazy page folder. */
export function plan(manifest, folders) {
  const entry = Object.keys(manifest).find((k) => manifest[k].isEntry);
  if (entry === undefined) throw new Error('the manifest has no entry chunk');
  const initial = closure(manifest, entry);
  const byFolder = {};
  const parts = {};
  for (const [key, chunk] of Object.entries(manifest)) {
    if (!chunk.isDynamicEntry) continue;
    const folder = folders.find((f) => key.startsWith(`src/pages/${f.folder}/`));
    // A chunk another chunk of the same page folder imports on demand (a QR encoder, a diff view) is a part with its own line.
    const nested =
      folder !== undefined &&
      Object.entries(manifest).some(
        ([other, c]) =>
          other !== key && other.startsWith(`src/pages/${folder.folder}/`) && (c.dynamicImports ?? []).includes(key),
      );
    if (folder === undefined || nested) {
      parts[key] = closure(manifest, key, initial);
      continue;
    }
    byFolder[folder.folder] ??= new Set();
    for (const file of closure(manifest, key, initial)) byFolder[folder.folder].add(file);
  }
  // Every registered page id gets a budget line; ids that share a folder share the measured bytes.
  const pages = {};
  for (const { id, folder } of folders) {
    pages[id] = new Set(byFolder[folder] ?? []);
  }
  return { initial, pages, parts };
}

const sum = (distDir, files) => [...files].reduce((n, f) => n + gzipBytes(join(distDir, f)), 0);

/** Measures one build. `folders` is `[{ id, folder }]` from the page registrations. */
export function measureAll(distDir, folders) {
  const manifest = JSON.parse(readFileSync(join(distDir, '.vite/manifest.json'), 'utf8')); // VERIFY: the app build writes a manifest like the vendor build
  const { initial, pages, parts } = plan(manifest, folders);
  const out = {
    initial_js_gzip: sum(
      distDir,
      [...initial].filter((f) => f.endsWith('.js')),
    ),
    initial_css_gzip: sum(
      distDir,
      [...initial].filter((f) => f.endsWith('.css')),
    ),
    kit_vendor_gzip: 0,
    module_cap_bytes: MODULE_BYTES,
  };
  const vendor = join(distDir, 'vendor');
  if (existsSync(vendor))
    out.kit_vendor_gzip = readdirSync(vendor)
      .filter((f) => f.endsWith('.js'))
      .reduce((n, f) => n + gzipBytes(join(vendor, f)), 0);
  for (const [id, files] of Object.entries(pages)) out[`page:${id}`] = sum(distDir, files);
  for (const [key, files] of Object.entries(parts)) out[`part:${key}`] = sum(distDir, files);
  return out;
}

/** Budgets from a measurement. The module cap is a constant, not a measurement, so it is copied as it is. */
export function deriveBudgets(measured) {
  return Object.fromEntries(
    Object.entries(measured).map(([k, v]) => [k, k === 'module_cap_bytes' ? v : withMargin(v)]),
  );
}

/** Lines for every key over its budget, and for every measured key that has no budget. Empty means pass. */
export function checkAll(measured, budgets) {
  const problems = [];
  for (const [key, bytes] of Object.entries(measured)) {
    if (key === 'module_cap_bytes') {
      if (budgets[key] !== bytes)
        problems.push(`${key}: budget ${budgets[key]} differs from the contract limit ${bytes}`);
      continue;
    }
    if (budgets[key] === undefined)
      problems.push(`${key}: no budget (${bytes} bytes measured); add one with --measure`);
    else if (bytes > budgets[key]) problems.push(`${key}: ${bytes} bytes is over the budget of ${budgets[key]}`);
  }
  for (const key of Object.keys(budgets))
    if (measured[key] === undefined) problems.push(`${key}: budget has no matching chunk; remove it`);
  return problems;
}

/** Page ids and folders from the registrations, with no build step. */
export async function pageFolders(pagesDir = join(root, 'src/pages')) {
  const out = [];
  for (const entry of readdirSync(pagesDir, { withFileTypes: true })) {
    const file = join(pagesDir, entry.name, 'register.ts');
    if (!entry.isDirectory() || !existsSync(file)) continue;
    const { default: page } = await import(pathToFileURL(file).href);
    const list = Array.isArray(page) ? page : [page];
    for (const item of list) {
      if (item?.id) out.push({ id: item.id, folder: entry.name });
    }
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dist = join(root, 'dist');
  const measured = measureAll(dist, await pageFolders());
  if (process.argv.includes('--measure')) {
    writeFileSync(join(root, 'budgets.json'), `${JSON.stringify(deriveBudgets(measured), null, 2)}\n`);
    console.log(`wrote budgets.json with ${Object.keys(measured).length} keys`);
  } else {
    const problems = checkAll(measured, JSON.parse(readFileSync(join(root, 'budgets.json'), 'utf8')));
    for (const line of problems) console.log(line);
    console.log(
      problems.length === 0
        ? `budgets: ${Object.keys(measured).length} keys within budget`
        : `budgets: ${problems.length} problem(s)`,
    );
    process.exitCode = problems.length === 0 ? 0 : 1;
  }
}
