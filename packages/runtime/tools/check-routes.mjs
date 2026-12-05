// Fails when a route has no declared access policy, or is declared where this check cannot see it. Every module named
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isRoute } from '../src/http/route.mjs';
import { listSourceFiles, parseRoot, readStripped } from './lib/route-scan.mjs';

export async function checkRoutes(root) {
  const violations = [];
  const seen = new Map();
  let routeCount = 0;
  for (const file of listSourceFiles(root, 'src')) {
    if (!file.endsWith('.routes.mjs')) {
      if (
        file !== 'src/http/route.mjs' &&
        file !== 'src/loader/routes.mjs' &&
        file !== 'src/kernel/stage-routes.mjs' &&
        file !== 'src/worker/health.mjs' &&
        /\bdefineRoute\s*\(/.test(readStripped(root, file))
      ) {
        violations.push(`${file}: declares a route outside a *.routes.mjs module, so the route check cannot see it`);
      }
      continue;
    }
    const loaded = await import(pathToFileURL(path.join(root, file)).href);
    if (!Array.isArray(loaded.routes)) {
      violations.push(`${file}: must export a routes array`);
      continue;
    }
    for (const route of loaded.routes) {
      if (!isRoute(route)) {
        violations.push(`${file}: an exported route was not made by defineRoute`);
        continue;
      }
      routeCount += 1;
      if (route.policy === null) violations.push(`${file}: ${route.id} declares no access policy`);
      if (seen.has(route.id)) violations.push(`${file}: ${route.id} is also declared in ${seen.get(route.id)}`);
      seen.set(route.id, file);
    }
  }
  if (routeCount === 0) violations.push('no route was found under src: the check scanned nothing');
  return { violations, routeCount };
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const { violations, routeCount } = await checkRoutes(parseRoot(process.argv));
  for (const violation of violations) console.error(violation);
  if (violations.length > 0) process.exit(1);
  console.log(`route check passed: ${routeCount} routes, every one declares a policy`);
}
