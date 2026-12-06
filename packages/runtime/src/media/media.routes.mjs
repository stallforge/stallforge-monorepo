// Core media upload and file serving. The runtime names no plugin; storage goes through the file-storage slot.
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { newId, nowIso } from '../store/normalize.mjs';
import { normalizeScope, runScoped } from '../tenancy/scope.mjs';
import { serveFile } from './serve.mjs';
import { MEDIA_PROVIDER_MAX_BYTES, readMediaPolicy } from './settings.mjs';
import { uploadStream } from './upload.mjs';

const COMMERCE = STAGES.filter((stage) => stage !== 'setup');

function storageOf(get) {
  return {
    async call(handler, input) {
      const { slots } = get();
      if (slots === undefined || typeof slots.call !== 'function') {
        throw new HttpError('unavailable', 'File storage is not available.');
      }
      // Exclusive file-storage: the host picks the single claimant.
      return slots.call(null, 'call', [{ slot: 'file-storage', handler, input }]);
    },
  };
}

/**
 * @param {() => {
 *   store: any,
 *   settings?: { get: Function },
 *   slots?: { call: Function, claimants?: Function },
 *   gate?: { wrap: Function } | null,
 *   scope?: () => { tenant?: string | null, store?: string | null },
 *   clock?: () => Date,
 * }} get
 */
export function createMediaRoutes(get) {
  const upload = defineRoute({
    method: 'POST',
    path: '/media/uploads',
    stages: COMMERCE,
    policy: { permission: 'media:write' },
    scoped: true,
    bodyMode: 'stream',
    maxBodyBytes: MEDIA_PROVIDER_MAX_BYTES,
    idempotency: 'none',
    handler: async (ctx) => {
      const { store, settings, clock = () => new Date() } = get();
      const policy = await readMediaPolicy(async (key) => {
        if (settings === undefined) return undefined;
        return settings.get(store, { owner: 'core', key });
      });
      const storage = storageOf(get);
      const provider = 'file-storage';
      const active = typeof get().scope === 'function' ? get().scope() : null;
      const tenant = ctx.tenant ?? ctx.scope?.tenant ?? active?.tenant ?? ctx.actor?.tenant_id ?? null;
      const storeId = ctx.store ?? ctx.scope?.store ?? active?.store ?? ctx.actor?.store_id ?? null;
      if (typeof tenant !== 'string' || typeof storeId !== 'string') {
        throw new HttpError('forbidden', 'A store scope is required to upload a file.');
      }
      const scoped = normalizeScope({ tenant, store: storeId });
      const out = await uploadStream({
        chunks: ctx.bodyStream,
        storage,
        policy,
        newId,
        record: async (row) => {
          await runScoped(store, scoped, (tx) =>
            tx.run(
              'INSERT INTO files (id, tenant_id, store_id, content_type, size, sha256, provider, storage_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
              [
                row.id,
                tenant,
                storeId,
                row.content_type,
                row.size,
                row.sha256,
                provider,
                row.storage_ref,
                nowIso(clock()),
              ],
            ),
          );
        },
      });
      return { status: 201, body: out };
    },
  });

  const serveInner = async (ctx) => {
    const { store } = get();
    const storage = storageOf(get);
    const tenant = ctx.tenant ?? ctx.scope?.tenant ?? null;
    const storeId = ctx.store ?? ctx.scope?.store ?? null;
    return serveFile({
      id: ctx.params.id,
      signal: ctx.headers?.abortSignal,
      storage,
      load: async (id) => {
        if (typeof tenant !== 'string' || typeof storeId !== 'string') return null;
        const scoped = normalizeScope({ tenant, store: storeId });
        return runScoped(store, scoped, (tx) =>
          tx.get('SELECT content_type, size, storage_ref FROM files WHERE id = ? AND tenant_id = ? AND store_id = ?', [
            id,
            tenant,
            storeId,
          ]),
        );
      },
    });
  };

  const serve = defineRoute({
    method: 'GET',
    path: '/media/files/:id',
    stages: COMMERCE,
    policy: { publishable: true },
    embed: true,
    prepare: async (req) => {
      const { gate } = get();
      if (gate !== null && gate !== undefined && typeof gate.prepare === 'function') {
        return gate.prepare(req, { routeKey: 'core:media.files', embed: true });
      }
      return null;
    },
    handler: async (ctx) => {
      if (ctx.tenant !== undefined && ctx.store !== undefined) {
        return serveInner(ctx);
      }
      const { gate } = get();
      if (gate !== null && gate !== undefined && typeof gate.wrap === 'function') {
        return gate.wrap(serveInner, { routeKey: 'core:media.files', embed: true })(ctx);
      }
      return serveInner(ctx);
    },
  });

  return [upload, serve];
}

export const routes = createMediaRoutes(() => {
  throw new Error('the media routes are not bound to the kernel');
});
