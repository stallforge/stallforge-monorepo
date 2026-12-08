// Read-only access to screen trees shipped in active plugin folders.
import { guarded } from '../http/admin-support.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { readPluginScreen } from './screens/plugin-file.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const NAME = { type: 'string', pattern: '^[a-z][a-z0-9-]{0,62}$', minLength: 1, maxLength: 63 };
const SCREEN_ID = { type: 'string', pattern: '^[a-z][a-z0-9-]{0,40}$', minLength: 1, maxLength: 41 };

function activePlugin(get, name) {
  const { loader, manifestOf } = get();
  const api = loader?.core ?? loader;
  const view = api?.get?.(name) ?? null;
  if (view === null || view.state !== 'active') return null;
  const manifest = manifestOf?.(name) ?? api?.manifestOf?.(name) ?? null;
  const bundle = api?.bundleOf?.(name) ?? null;
  if (manifest === null || bundle?.dir == null) return null;
  return { name, dir: bundle.dir, manifest };
}

export function createRoutes(get) {
  return [
    defineRoute({
      method: 'GET',
      path: '/api/admin/plugin-screens/:plugin/:id',
      stages: afterSetup,
      policy: { authenticated: true },
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['plugin', 'id'],
          properties: { plugin: NAME, id: SCREEN_ID },
        },
      },
      handler: guarded(async (ctx) => {
        const plugin = activePlugin(get, ctx.params.plugin);
        if (plugin === null) throw new HttpError('not_found', 'No such plugin screen.');
        const file = readPluginScreen(plugin, ctx.params.id);
        if (!file.ok) {
          if (file.code === 'manifest_invalid') {
            throw new HttpError('manifest_invalid', file.message, { details: { problems: file.problems } });
          }
          throw new HttpError('not_found', 'No such plugin screen.');
        }
        if (!(await ctx.can(file.permission))) {
          throw new HttpError('forbidden', 'You do not hold the permission this screen requires.');
        }
        return {
          body: {
            plugin: file.plugin,
            id: file.id,
            tree: file.tree,
            readonly: true,
          },
        };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the plugin screen routes are not bound to the kernel');
});
