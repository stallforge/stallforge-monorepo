// Fails on code that bypasses the route layer. Each rule inspects one source file (comments removed) and returns
// the findings for that file. Also keeps the core free of plugin packages and keeps core plugins on the public SDK.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listSourceFiles, parseRoot, readStripped, stripComments } from './lib/route-scan.mjs';

const LAYER = 'src/http/layer.mjs';
const SERVER = 'src/http/server.mjs';
const specifiers = (text) =>
  [...text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);

export const RULES = [
  {
    name: 'the router and its Node adapter are imported only by the layer and the server module, main entry only',
    check: (file, text) =>
      specifiers(text).filter(
        (s) =>
          (/^hono(?:\/|$)/.test(s) && !(file === LAYER && s === 'hono')) ||
          (s.startsWith('@hono/') && !(file === SERVER && s === '@hono/node-server')),
      ),
  },
  {
    name: 'routes are registered only through the route layer (no direct routing calls)',
    check: (file, text) =>
      /\b(?:app|router|hono)\s*\.\s*(?:get|post|put|patch|delete|all|use|route|mount|basePath|options|head)\s*\(/.test(
        text,
      ) ||
      (file !== LAYER && /\b(?:app|router|hono)\s*\.\s*on\s*\(/.test(text))
        ? ['direct routing call']
        : [],
  },
  {
    name: 'no router helper that carries security behaviour',
    check: (_file, text) => (/\b(?:serveStatic|bodyLimit)\s*\(/.test(text) ? ['serveStatic or bodyLimit call'] : []),
  },
  {
    name: 'production code never imports the SDK test host, test kit or loader, fixtures or a plugins folder',
    check: (_file, text) =>
      specifiers(text).filter(
        (s) =>
          /^#sdk\/(testkit|host-fake|loader)\b/.test(s) ||
          /plugin-sdk\/(src|testkit)/.test(s) ||
          /(^|\/)(fixtures|plugins)\//.test(s),
      ),
  },
  {
    name: 'the core names no plugin package',
    check: (_file, text) =>
      specifiers(text).filter((s) => /^(?:@[^/]+\/)?plugin-(?!sdk\b)/.test(s) || /-plugin(?:\/|$)/.test(s)),
  },
  {
    name: 'no session-level advisory lock, named statement, listen or notify in production code; no database driver in the runtime',
    check: (_file, text) => [
      ...(/\b(?:pg_advisory_lock|pg_try_advisory_lock|pg_advisory_unlock)\b|\bPREPARE\s+\w+|\bDEALLOCATE\b|\b(?:LISTEN|NOTIFY)\s+\w+/.test(
        text,
      )
        ? ['session lock, named statement, listen or notify']
        : []),
      ...specifiers(text).filter((s) => s === 'pg' || s === 'postgres' || s.startsWith('pg/')),
    ],
  },
  {
    name: 'createRouteLayer is called only in the layer module and the assembly; startServer only in the assembly and commands',
    check: (file, text) => {
      const findings = [];
      if (
        /\bcreateRouteLayer\s*\(/.test(text) &&
        file !== LAYER &&
        file !== 'src/kernel/assemble.mjs' &&
        file !== 'src/worker/health.mjs'
      ) {
        findings.push('createRouteLayer call outside the layer and assembly');
      }
      if (
        /\bstartServer\s*\(/.test(text) &&
        file !== SERVER &&
        file !== 'src/kernel/assemble.mjs' &&
        file !== 'src/worker/health.mjs' &&
        !file.startsWith('src/commands/')
      ) {
        findings.push('startServer call outside the assembly and commands');
      }
      return findings;
    },
  },
];

const NODE_ALLOWED = /^node:(buffer|util|events|path|url|assert|string_decoder)$/;
const sdkPackageOf = (root) =>
  JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).imports?.['#sdk'] ?? null;
function sourceFiles(dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, found);
    else if (/\.(mjs|js|ts)$/.test(entry.name)) found.push(full);
  }
  return found;
}

/** Core plugins (<root>/plugins/<name>/) may import only the SDK package, the small node: list and their own files. */
export function checkCorePlugins(root) {
  const violations = [];
  const base = path.join(root, 'plugins');
  if (!fs.existsSync(base)) return { violations, files: 0 };
  const sdk = sdkPackageOf(root);
  let files = 0;
  for (const folder of fs
    .readdirSync(base, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name !== 'node_modules')) {
    const own = path.join(base, folder.name);
    for (const file of sourceFiles(own)) {
      files += 1;
      const text = stripComments(fs.readFileSync(file, 'utf8')).replace(/^\s*import\s+type\b[^\n]*$/gm, '');
      for (const spec of specifiers(text)) {
        if (spec === sdk || NODE_ALLOWED.test(spec)) continue;
        if (spec.startsWith('.')) {
          if (!path.resolve(path.dirname(file), spec).startsWith(own + path.sep))
            violations.push(`${path.relative(root, file)}: imports ${spec}, which leaves the plugin folder`);
          continue;
        }
        violations.push(
          `${path.relative(root, file)}: imports ${spec}; a core plugin may import only the SDK, the allowed node: modules and its own files`,
        );
      }
    }
  }
  return { violations, files };
}

/**
 * True when source quotes the plugin name as a value, or hard-codes /plugins/<name>.
 * Path segments such as /media/uploads or ../media/media.routes.mjs do not count: those name a
 * feature area or a module path, not the plugin folder.
 */
function namesPlugin(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`['"\`]${escaped}['"\`]`).test(text) || new RegExp(`/plugins/${escaped}(?:/|['"\`])`).test(text);
}

/** The core names no plugin: no string in src equals a plugin folder name, the fake payment plugin or a reference plugin. */
export function checkNoPluginNames(root) {
  const names = new Set(['fake-payment']);
  const base = path.join(root, 'plugins');
  if (fs.existsSync(base))
    for (const e of fs.readdirSync(base, { withFileTypes: true }))
      if (e.isDirectory() && e.name !== 'node_modules') names.add(e.name);
  const violations = [];
  for (const file of listSourceFiles(root, 'src')) {
    const text = readStripped(root, file);
    for (const name of names) {
      if (name.length >= 3 && namesPlugin(text, name)) violations.push(`${file}: names the plugin ${name}`);
    }
    if (/['"`]ref-[a-z][a-z-]*['"`]/.test(text)) violations.push(`${file}: names a reference plugin`);
  }
  return { violations };
}

/** Packages under the monorepo must not hard-code community/core plugin folder names (database-postgres is the image driver exception). */
export function checkNoPluginFolderLiterals(monorepoRoot) {
  const base = path.join(monorepoRoot, 'plugins');
  /** @type {string[]} */
  const names = [];
  if (fs.existsSync(base)) {
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== 'database-postgres')
        names.push(entry.name);
    }
  }
  const packages = ['packages/runtime/src', 'packages/contracts/src', 'packages/plugin-sdk/src'];
  /** @type {string[]} */
  const violations = [];
  for (const rel of packages) {
    const dir = path.join(monorepoRoot, rel);
    if (!fs.existsSync(dir)) continue;
    for (const file of sourceFiles(dir)) {
      const text = stripComments(fs.readFileSync(file, 'utf8'));
      const relative = path.relative(monorepoRoot, file).split(path.sep).join('/');
      for (const name of names) {
        if (name.length >= 3 && namesPlugin(text, name))
          violations.push(`${relative}: names the plugin folder ${name}`);
      }
    }
  }
  return { violations };
}

export function checkBoundaries(root) {
  const violations = [];
  for (const file of listSourceFiles(root, 'src')) {
    const text = readStripped(root, file);
    for (const rule of RULES)
      for (const finding of rule.check(file, text)) violations.push(`${file}: ${rule.name}: ${finding}`);
  }
  const monorepoRoot = path.resolve(root, '../..');
  violations.push(
    ...checkCorePlugins(root).violations,
    ...checkNoPluginNames(root).violations,
    ...checkNoPluginFolderLiterals(monorepoRoot).violations,
  );
  return { violations };
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const { violations } = checkBoundaries(parseRoot(process.argv));
  for (const violation of violations) console.error(violation);
  if (violations.length > 0) process.exit(1);
  console.log('boundary check passed');
}
