// Discovers every admin API route module in this folder so later plans add a file and never edit shared wiring.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function loadModules(dir) {
  const loaded = [];
  for (const name of readdirSync(dir)
    .filter((entry) => entry.endsWith('.routes.mjs'))
    .sort()) {
    const mod = await import(pathToFileURL(path.join(dir, name)).href);
    if (typeof mod.createRoutes !== 'function') {
      throw new TypeError(`${name} must export createRoutes(get)`);
    }
    loaded.push([name, mod.createRoutes]);
  }
  return loaded;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const loaded = await loadModules(here);

export const ADMIN_API_MODULES = Object.freeze(loaded.map(([name]) => name));
export const createAdminApiRoutes = (get) => loaded.flatMap(([, create]) => create(get));
