import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const IMPORT_KEYS = Object.freeze({
  react: 'react',
  'react-dom': 'react-dom',
  'react-dom-client': 'react-dom/client',
  'react-jsx-runtime': 'react/jsx-runtime',
  'admin-kit': 'admin-kit',
});

/**
 * @param {Record<string, { file?: string, name?: string, src?: string }>} manifest
 * @param {string} entry
 */
function resolveManifestEntry(manifest, entry) {
  if (manifest[entry]?.file) return manifest[entry];
  const bySrc = `vendor/${entry}.ts`;
  if (manifest[bySrc]?.file) return manifest[bySrc];
  for (const value of Object.values(manifest)) {
    if (value && typeof value === 'object' && value.name === entry && typeof value.file === 'string') {
      return value;
    }
  }
  return null;
}

/**
 * @param {Record<string, { file?: string, name?: string, src?: string }>} manifest
 * @param {string} base
 */
export function buildImportMap(manifest, base) {
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  /** @type {Record<string, string>} */
  const imports = {};
  for (const [entry, importKey] of Object.entries(IMPORT_KEYS)) {
    const item = resolveManifestEntry(manifest, entry);
    if (item === null || typeof item.file !== 'string') {
      throw new Error(`vendor manifest is missing entry ${entry}`);
    }
    imports[importKey] = `${normalizedBase}vendor/${path.basename(item.file)}`;
  }
  const sorted = Object.fromEntries(
    Object.keys(imports)
      .sort()
      .map((key) => [key, imports[key]]),
  );
  return { imports: sorted };
}

function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(here, '..');
  const base = process.env.ADMIN_BASE ?? '/admin/';
  const manifestPath = path.join(root, 'dist/vendor/.vite/manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const map = buildImportMap(manifest, base);
  const out = path.join(root, 'dist/importmap.json');
  writeFileSync(out, `${JSON.stringify(map)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
