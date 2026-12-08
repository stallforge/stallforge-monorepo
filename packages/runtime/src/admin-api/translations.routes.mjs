// Serve plugin translation packs and list available locales.
import { guarded } from '../http/admin-support.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { loadPack } from './i18n/pack.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const NAME = { type: 'string', pattern: '^[a-z][a-z0-9-]{0,62}$', minLength: 1, maxLength: 63 };
const LOCALE = {
  type: 'string',
  pattern: '^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$',
  minLength: 2,
  maxLength: 20,
};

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

function listActive(get) {
  const { loader, manifestOf } = get();
  const api = loader?.core ?? loader;
  if (api == null || typeof api.list !== 'function') return [];
  const out = [];
  for (const view of api.list()) {
    if (view?.state !== 'active' || typeof view.name !== 'string') continue;
    const manifest = manifestOf?.(view.name) ?? api.manifestOf?.(view.name) ?? null;
    const bundle = api.bundleOf?.(view.name) ?? null;
    if (manifest === null || bundle?.dir == null) continue;
    out.push({ name: view.name, dir: bundle.dir, manifest });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function createRoutes(get) {
  return [
    defineRoute({
      method: 'GET',
      path: '/api/admin/locales',
      stages: afterSetup,
      policy: { authenticated: true },
      handler: guarded(async () => {
        const { config } = get();
        const plugins = [];
        for (const plugin of listActive(get)) {
          const translations =
            plugin.manifest?.translations !== null &&
            typeof plugin.manifest?.translations === 'object' &&
            !Array.isArray(plugin.manifest.translations)
              ? plugin.manifest.translations
              : {};
          const locales = Object.keys(translations).sort();
          if (locales.length === 0) continue;
          plugins.push({ plugin: plugin.name, locales });
        }
        return {
          body: {
            default: config.adminDefaultLocale ?? 'en',
            plugins,
          },
        };
      }),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/admin/translations/:plugin/:locale',
      stages: afterSetup,
      policy: { authenticated: true },
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['plugin', 'locale'],
          properties: { plugin: NAME, locale: LOCALE },
        },
      },
      handler: guarded(async (ctx) => {
        const plugin = activePlugin(get, ctx.params.plugin);
        if (plugin === null) throw new HttpError('not_found', 'No such plugin.');
        const pack = loadPack({
          manifest: plugin.manifest,
          pluginDir: plugin.dir,
          locale: ctx.params.locale,
        });
        if (!pack.ok) throw new HttpError(pack.code, pack.message);
        return {
          body: {
            plugin: plugin.name,
            locale: ctx.params.locale,
            strings: pack.strings,
          },
        };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the admin translation routes are not bound to the kernel');
});
