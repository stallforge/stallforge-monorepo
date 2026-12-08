// Fails when a route has no declared access policy, or is declared where this check cannot see it. Every module named
// *.routes.mjs under src is loaded. Plugin manifests are also scanned so a publishable route without an allow-list file
// fails the stage, and every publishable (and embed) route is listed with its allow-list path.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkPublicFieldFiles } from '#contracts/src/manifest/validate.mjs';
import { isRoute } from '../src/http/route.mjs';
import { listSourceFiles, parseRoot, readStripped } from './lib/route-scan.mjs';

function pluginsDirs(root) {
  const local = path.join(root, 'plugins');
  if (fs.existsSync(local)) return [local];
  const mono = path.join(path.resolve(root, '../..'), 'plugins');
  return fs.existsSync(mono) ? [mono] : [];
}

function listPluginManifests(root) {
  const found = [];
  for (const base of pluginsDirs(root)) {
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = path.join(base, entry.name, 'plugin.json');
      if (fs.existsSync(file)) found.push(file);
    }
  }
  return found.sort();
}

export async function checkRoutes(root) {
  const violations = [];
  const seen = new Map();
  const publishableRoutes = [];
  const customerRoutes = [];
  const cachedRoutes = [];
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
      if (
        typeof route.policy?.reason === 'string' &&
        route.policy.reason.startsWith('static:') &&
        file !== 'src/admin-api/static.routes.mjs' &&
        file !== 'src/admin-api/static-modules.routes.mjs'
      ) {
        violations.push(
          `${file}: ${route.id} uses a static: public reason outside src/admin-api/static.routes.mjs and src/admin-api/static-modules.routes.mjs`,
        );
      }
      if (seen.has(route.id)) violations.push(`${file}: ${route.id} is also declared in ${seen.get(route.id)}`);
      seen.set(route.id, file);
      if (route.policy?.publishable === true) {
        const embed = route.embed === true ? ' (embed)' : '';
        publishableRoutes.push(`${route.id}${embed}`);
      } else if (route.policy?.customer === true) {
        customerRoutes.push(`${route.id}`);
      }
    }
  }

  for (const manifestPath of listPluginManifests(root)) {
    const rel = path.relative(root, manifestPath).split(path.sep).join('/');
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      violations.push(`${rel}: plugin manifest is not valid JSON`);
      continue;
    }
    const pluginDir = path.dirname(manifestPath);
    const pluginName = manifest.name ?? path.basename(pluginDir);
    for (const [index, route] of (manifest.routes ?? []).entries()) {
      const where = `${rel}: routes[${index}] ${route.method ?? '?'} ${route.path ?? '?'}`;
      if (route.policy === undefined || route.policy === null || route.policy === '') {
        violations.push(`${where}: declares no access policy`);
        continue;
      }
      routeCount += 1;
      if (route.policy === 'publishable') {
        const allow = route.public_fields ?? '(missing allow-list)';
        const embed = route.embed === true ? ' (embed)' : '';
        publishableRoutes.push(`${pluginName} ${route.method} ${route.path}${embed} allow-list ${allow}`);
        if (route.cache !== undefined) {
          const events = (route.cache.invalidated_by ?? []).join(', ');
          cachedRoutes.push(
            `${pluginName} ${route.method} ${route.path} ttl ${route.cache.ttl_seconds}s events ${events}`,
          );
        }
      } else if (route.policy === 'customer') {
        const allow = route.public_fields ?? '(missing allow-list)';
        if (route.public_fields === undefined) {
          violations.push(`${where}: customer route must declare public_fields`);
        }
        customerRoutes.push(`${pluginName} ${route.method} ${route.path} allow-list ${allow}`);
      }
    }
    for (const problem of checkPublicFieldFiles(manifest, pluginDir)) {
      violations.push(`${rel}: ${problem}`);
    }
  }

  if (routeCount === 0) violations.push('no route was found under src: the check scanned nothing');
  return { violations, routeCount, publishableRoutes, customerRoutes, cachedRoutes };
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const { violations, routeCount, publishableRoutes, customerRoutes, cachedRoutes } = await checkRoutes(
    parseRoot(process.argv),
  );
  for (const line of publishableRoutes) console.log(`publishable: ${line}`);
  for (const line of customerRoutes) console.log(`customer: ${line}`);
  for (const line of cachedRoutes) console.log(`cached: ${line}`);
  for (const violation of violations) console.error(violation);
  if (violations.length > 0) process.exit(1);
  console.log(`route check passed: ${routeCount} routes, every one declares a policy`);
}
