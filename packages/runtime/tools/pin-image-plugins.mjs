#!/usr/bin/env node
// Writes image-plugins.json for every plugin folder that contains a verified bundle.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBundle, readManifest } from '../src/loader/bundle.mjs';

function parseArgs(argv) {
  const out = { plugins: null, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--plugins') out.plugins = argv[++i];
    else if (arg === '--out') out.out = argv[++i];
    else throw new Error(`unknown argument ${arg}`);
  }
  if (!out.plugins || !out.out) throw new Error('usage: pin-image-plugins.mjs --plugins <folder> --out <file>');
  return out;
}

export function pinImagePlugins({ pluginsDir, outFile }) {
  const plugins = [];
  for (const name of fs.readdirSync(pluginsDir).sort()) {
    const dir = path.join(pluginsDir, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    if (!fs.existsSync(path.join(dir, 'plugin.json'))) continue;
    const entry = { name, dir, trust: 'official', source: 'image' };
    const { manifest, manifestBytes } = readManifest(entry);
    const { sha256 } = readBundle(entry, manifest, manifestBytes);
    if (typeof sha256 !== 'string') {
      throw new Error(`${name}: the plugin folder has no verified bundle to pin`);
    }
    plugins.push({ name: manifest.name ?? name, sha256 });
  }
  const payload = `${JSON.stringify({ format: 1, plugins }, null, 2)}\n`;
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, payload);
  return { plugins, bytes: Buffer.byteLength(payload) };
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = pinImagePlugins({ pluginsDir: args.plugins, outFile: args.out });
    console.log(`pinned ${result.plugins.length} plugin(s) to ${args.out}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
