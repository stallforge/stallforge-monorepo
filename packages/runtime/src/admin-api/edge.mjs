// Cross-cutting request wrappers for the admin API layer. Later plans add a *.edge.mjs file here.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { toHttpError } from '../http/errors.mjs';

export async function loadEdges(dir) {
  const loaded = [];
  for (const name of readdirSync(dir)
    .filter((entry) => entry.endsWith('.edge.mjs'))
    .sort()) {
    const mod = await import(pathToFileURL(path.join(dir, name)).href);
    if (typeof mod.createEdge !== 'function') {
      throw new TypeError(`${name} must export createEdge(get)`);
    }
    loaded.push([name, mod.createEdge]);
  }
  return loaded;
}

function errorResponse(error) {
  const failure = toHttpError(error);
  return new Response(
    JSON.stringify({
      error: {
        code: failure.code,
        message: failure.message,
      },
    }),
    {
      status: failure.status,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      },
    },
  );
}

export async function createEdgeChain(get, { dir = path.dirname(fileURLToPath(import.meta.url)) } = {}) {
  const loaded = await loadEdges(dir);
  const edges = loaded.map(([, create]) => create(get));

  function wrapFetch(fetch) {
    if (edges.length === 0) return fetch;
    return async function edgedFetch(request, env) {
      let index = 0;
      const next = async (req, nextEnv) => {
        if (index >= edges.length) return fetch(req, nextEnv);
        const edge = edges[index];
        index += 1;
        try {
          return await edge(req, nextEnv, next);
        } catch (error) {
          return errorResponse(error);
        }
      };
      try {
        return await next(request, env);
      } catch (error) {
        return errorResponse(error);
      }
    };
  }

  return { wrapFetch, modules: Object.freeze(loaded.map(([name]) => name)) };
}
