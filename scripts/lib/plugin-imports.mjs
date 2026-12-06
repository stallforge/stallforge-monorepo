// Scans plugin and template sources for imports that leave the SDK boundary.
import fs from 'node:fs';
import path from 'node:path';
import { brand } from '@stallforge/contracts/brand';

const SDK = `${brand.packageScope}/plugin-sdk`;
const SKIP_PLUGINS = new Set(['database-postgres']);
const SOURCE_EXT = /\.(mjs|js|cjs|ts|mts)$/;
// Bundled file-storage image plugins may use the storage scan profile built-ins (and path, which the default scan allows).
const STORAGE_NODE = new Set(['node:fs', 'node:fs/promises', 'node:crypto', 'node:path']);

const specifiers = (text) =>
  [...text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g)].map((match) => match[1]);

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && SOURCE_EXT.test(entry.name)) out.push(full);
  }
  return out;
}

function isAllowed(specifier, { storage = false } = {}) {
  if (specifier.startsWith('.')) return true;
  if (specifier === SDK || specifier.startsWith(`${SDK}/`)) return true;
  // Package "imports" map aliases that resolve to the SDK (keeps brand literals out of source).
  if (specifier === '#sdk' || specifier.startsWith('#sdk/')) return true;
  if (storage && STORAGE_NODE.has(specifier)) return true;
  return false;
}

function pluginType(pluginDir) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'));
    return typeof manifest.type === 'string' ? manifest.type : null;
  } catch {
    return null;
  }
}

function collectPluginSrcRoots(root) {
  /** @type {Array<{ src: string, storage: boolean }>} */
  const roots = [];
  const pluginsDir = path.join(root, 'plugins');
  if (fs.existsSync(pluginsDir)) {
    for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || SKIP_PLUGINS.has(entry.name)) continue;
      const pluginDir = path.join(pluginsDir, entry.name);
      const src = path.join(pluginDir, 'src');
      if (fs.existsSync(src)) roots.push({ src, storage: pluginType(pluginDir) === 'file-storage' });
    }
  }
  const templates = path.join(root, 'templates', 'plugin-template', 'templates');
  if (fs.existsSync(templates)) {
    for (const entry of fs.readdirSync(templates, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const src = path.join(templates, entry.name, 'src');
      if (fs.existsSync(src)) roots.push({ src, storage: false });
    }
  }
  return roots;
}

/**
 * @param {string} root monorepo root
 * @returns {Array<{ file: string, line: number, specifier: string }>}
 */
export function findPluginImportViolations(root) {
  /** @type {Array<{ file: string, line: number, specifier: string }>} */
  const violations = [];
  for (const { src: srcRoot, storage } of collectPluginSrcRoots(root)) {
    for (const file of walk(srcRoot)) {
      const relative = path.relative(root, file).split(path.sep).join('/');
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((line, index) => {
        for (const specifier of specifiers(line)) {
          if (isAllowed(specifier, { storage })) continue;
          violations.push({ file: relative, line: index + 1, specifier });
        }
      });
    }
  }
  return violations;
}
