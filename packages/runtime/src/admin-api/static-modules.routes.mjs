// Plugin admin modules, served by content hash. The route answers only from the index of enabled, eligible plugins.
import nodeFs from 'node:fs';
import { sha256Hex } from '../admin/module-index.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';

const PLUGIN = '^[a-z][a-z0-9-]{0,40}$';
const HASH = '^[0-9a-f]{64}$';

export function createRoutes(get, { fs = nodeFs } = {}) {
  return [
    defineRoute({
      method: 'GET',
      path: '/api/admin/modules/:plugin/:hash',
      stages: STAGES,
      policy: {
        public: true,
        reason: 'static: content-addressed plugin module, public code with no data and no credentials',
      },
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['plugin', 'hash'],
          properties: {
            plugin: { type: 'string', pattern: PLUGIN, minLength: 1, maxLength: 41 },
            hash: { type: 'string', pattern: HASH, minLength: 64, maxLength: 64 },
          },
        },
      },
      handler: async (ctx) => {
        const services = get();
        const index = services.moduleIndex;
        if (index == null || typeof index.find !== 'function') {
          throw new HttpError('not_found', 'No such module.');
        }
        const item = index.find(ctx.params.plugin, ctx.params.hash);
        if (item === null) throw new HttpError('not_found', 'No such module.');
        // Read again and compare, so a file changed after indexing is never served under the old hash.
        let bytes;
        try {
          bytes = fs.readFileSync(item.file);
        } catch {
          throw new HttpError('not_found', 'No such module.');
        }
        if (sha256Hex(bytes) !== item.hash) throw new HttpError('not_found', 'No such module.');
        return {
          status: 200,
          headers: {
            'content-type': 'text/javascript; charset=utf-8',
            'x-content-type-options': 'nosniff',
            'cache-control': 'public, max-age=31536000, immutable',
            // Public code addressed by its own hash, fetched without credentials, so any admin origin may import it.
            'access-control-allow-origin': '*',
          },
          text: bytes.toString('utf8'),
        };
      },
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the module routes are not bound to the kernel');
});
