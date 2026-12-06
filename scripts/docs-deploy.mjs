#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deployDocs } from './lib/docs-deploy.mjs';

const push = process.argv.includes('--push');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @param {string} outDir
 */
function buildSite(outDir) {
  const result = spawnSync('npm', ['run', 'docs:build'], {
    cwd: root,
    env: { ...process.env, DOCS_OUT_DIR: outDir },
    encoding: 'utf8',
    stdio: 'inherit',
  });
  if (result.status !== 0) throw new Error('docs:build failed');
  // VitePress writes to docs/.vitepress/dist by default; copy into outDir.
  const dist = path.join(root, 'docs', '.vitepress', 'dist');
  const copy = spawnSync('bash', ['-lc', `cp -a "${dist}/." "${outDir}/"`], { encoding: 'utf8' });
  if (copy.status !== 0) throw new Error(`failed to copy build output: ${copy.stderr}`);
}

const result = await deployDocs({
  repoRoot: root,
  build: buildSite,
  push,
});
console.log(`gh-pages commit ${result.commit}${result.createdOrphan ? ' (orphan branch created)' : ''}`);
