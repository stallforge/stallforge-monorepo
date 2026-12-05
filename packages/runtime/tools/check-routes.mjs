// Fails when a registered route has no valid policy. A stub until the HTTP layer creates src/http/registry.mjs, which
// exports listRoutes() -> [{ method, path, policy }]: without it the tool says "NOT RUN" and exits 0, unless
// --require-registry is given (the HTTP layer turns that flag on in the package script).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REGISTRY_FILE = 'src/http/registry.mjs';
const PERMISSION = /^[a-z][a-z0-9_-]*:([a-z][a-z0-9_-]*|\*)$/;

export function policyProblem(policy) {
  if (policy === null || typeof policy !== 'object' || Array.isArray(policy)) return 'no policy';
  const keys = Object.keys(policy);
  if (keys.length === 1 && 'permission' in policy)
    return PERMISSION.test(String(policy.permission)) ? null : 'permission must look like resource:operation';
  if (keys.length === 1 && 'authenticated' in policy)
    return policy.authenticated === true ? null : 'authenticated must be true';
  if (keys.length === 2 && policy.public === true && 'reason' in policy)
    return String(policy.reason).trim().length >= 5 ? null : 'a public route needs a written reason';
  return 'unknown policy form';
}

export const findRoutesWithoutPolicy = (routes) =>
  routes
    .map((route) => ({ route: `${route.method} ${route.path}`, problem: policyProblem(route.policy) }))
    .filter((item) => item.problem !== null);

// Returns the exit code. The output functions are parameters so a test can capture them.
export async function run({ root, requireRegistry = false, out = console.log, err = console.error }) {
  const file = path.join(root, REGISTRY_FILE);
  if (!fs.existsSync(file)) {
    if (requireRegistry) err(`route registry ${REGISTRY_FILE} does not exist`);
    else out(`NOT RUN: ${REGISTRY_FILE} does not exist yet, so no route was checked`);
    return requireRegistry ? 1 : 0;
  }
  const { listRoutes } = await import(pathToFileURL(file).href);
  if (typeof listRoutes !== 'function') {
    err(`${REGISTRY_FILE} must export listRoutes()`);
    return 1;
  }
  const routes = await listRoutes();
  const problems = findRoutesWithoutPolicy(routes);
  for (const item of problems) err(`${item.route}: ${item.problem}`);
  if (problems.length === 0) out(`route policy check passed for ${routes.length} routes`);
  return problems.length > 0 ? 1 : 0;
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  process.exitCode = await run({ root, requireRegistry: process.argv.includes('--require-registry') });
}
