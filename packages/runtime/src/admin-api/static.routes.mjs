// Public routes that serve the built admin from the runtime's own origin.
import fs from 'node:fs';
import path from 'node:path';
import { createAdminStatic } from '../admin-static/handler.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute } from '../http/route.mjs';

const POLICY = Object.freeze({
  public: true,
  reason: 'static: serves the built admin files and the page shell, no data',
});

const PATHS = Object.freeze(['/admin', '/admin/:a', '/admin/:a/:b', '/admin/:a/:b/:c', '/admin/:a/:b/:c/:d']);

/** @type {{ dir: string, handle: ReturnType<typeof createAdminStatic> } | null} */
let cached = null;

function requestPath(ctx) {
  const parts = [ctx.params.a, ctx.params.b, ctx.params.c, ctx.params.d].filter((part) => part !== undefined);
  return parts.length === 0 ? '/admin' : `/admin/${parts.join('/')}`;
}

function resolveHandle(services) {
  if (services.config?.adminServe !== true) return null;
  const dir = services.adminDir;
  if (typeof dir !== 'string' || dir.length === 0) return null;
  const index = path.join(dir, 'index.html');
  if (!fs.existsSync(index) || !fs.statSync(index).isFile()) return null;
  if (cached === null || cached.dir !== dir) {
    cached = {
      dir,
      handle: createAdminStatic({ dir, apiBase: services.adminApiBase ?? '' }),
    };
  }
  return cached.handle;
}

export function createRoutes(get) {
  const serve = async (ctx) => {
    const handle = resolveHandle(get());
    if (handle === null) throw new HttpError('not_found', 'No such route.');
    return handle({ pathname: requestPath(ctx), headers: ctx.headers });
  };
  return PATHS.map((routePath) =>
    defineRoute({
      method: 'GET',
      path: routePath,
      stages: ['system', 'commerce'],
      policy: POLICY,
      handler: serve,
    }),
  );
}

export const routes = createRoutes(() => {
  throw new Error('the admin routes are not bound to the kernel');
});
