// Fails on code that bypasses the route layer. Each rule inspects one source file (comments removed) and returns
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listSourceFiles, parseRoot, readStripped } from './lib/route-scan.mjs';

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
];

export function checkBoundaries(root) {
  const violations = [];
  for (const file of listSourceFiles(root, 'src')) {
    const text = readStripped(root, file);
    for (const rule of RULES)
      for (const finding of rule.check(file, text)) violations.push(`${file}: ${rule.name}: ${finding}`);
  }
  return { violations };
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const { violations } = checkBoundaries(parseRoot(process.argv));
  for (const violation of violations) console.error(violation);
  if (violations.length > 0) process.exit(1);
  console.log('boundary check passed');
}
