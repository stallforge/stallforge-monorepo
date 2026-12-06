// Bundles required core plugins for test image folders. Uses only the public CLI package
// surface (checkPlugin builds twice; writeBundle and verifyBundle live on the bundle export).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkPlugin } from '@stallforge/cli';
import { verifyBundle, writeBundle } from '@stallforge/cli/bundle';
import { createRun } from './test-resources.mjs';

const SKIP = new Set(['database-postgres']);

/**
 * @param {string} root monorepo root
 * @returns {string[]} sorted plugin folder names with required: true
 */
export function listCorePlugins(root) {
  const base = path.join(root, 'plugins');
  if (!fs.existsSync(base)) return [];
  /** @type {string[]} */
  const names = [];
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory() || SKIP.has(entry.name)) continue;
    const file = path.join(base, entry.name, 'plugin.json');
    if (!fs.existsSync(file)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (manifest?.required === true) names.push(entry.name);
    } catch {
      // Ignore unreadable or invalid manifests when listing.
    }
  }
  return names.sort();
}

/**
 * Build a plugin source folder twice (via checkPlugin), write a verified bundle folder, and
 * return its path. Temporary directories register with the shared test-resources helper.
 * @param {string} dir plugin source directory
 * @param {{ run?: ReturnType<typeof createRun> }} [options]
 * @returns {Promise<string>} path of the verified bundle folder
 */
export async function buildCorePlugin(dir, { run } = {}) {
  const owner = run ?? createRun({ name: 'core-plugin-build' });
  const result = await checkPlugin(dir, { builds: 2 });
  if (result.errors.length > 0 || result.bundle === null) {
    throw new Error(`build failed for ${path.basename(dir)}: ${result.errors.join('; ') || 'no bundle'}`);
  }
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), `${owner.namePrefix}bundle-`));
  owner.register({
    kind: 'tempdir',
    id: `bundle-${path.basename(dir)}-${outRoot.slice(-6)}`,
    name: outRoot,
    cleanup: () => fs.rmSync(outRoot, { recursive: true, force: true }),
  });
  const written = writeBundle({
    outRoot,
    raw: result.raw,
    manifest: result.manifest,
    bundle: result.bundle,
    sourceDir: dir,
  });
  const verified = verifyBundle(written.dir);
  if (!verified.ok) {
    throw new Error(`bundle verify failed for ${result.name}: ${verified.problems.join('; ')}`);
  }
  return written.dir;
}

/**
 * Copy built bundles into an image folder under each plugin name.
 * @param {string} imageDir
 * @param {Array<{ name: string, bundleDir: string }>} names
 */
export function installCorePlugins(imageDir, names) {
  fs.mkdirSync(imageDir, { recursive: true });
  for (const item of names) {
    if (typeof item?.name !== 'string' || typeof item?.bundleDir !== 'string') {
      throw new TypeError('installCorePlugins expects { name, bundleDir } entries');
    }
    const dest = path.join(imageDir, item.name);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(item.bundleDir, dest, { recursive: true });
  }
}
