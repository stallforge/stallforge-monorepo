import { pseudoPack } from './pseudo.ts';
import type { Pack } from './resolve.ts';

type JsonModule = { default: Pack } | Pack;

/** Merge English locale JSON modules into one pack. */
export async function loadEnglishFromModules(modules: Record<string, () => Promise<JsonModule>>): Promise<Pack> {
  const merged: Record<string, string> = {};
  for (const load of Object.values(modules)) {
    const mod = await load();
    const data = 'default' in mod && mod.default ? mod.default : (mod as Pack);
    Object.assign(merged, data);
  }
  return Object.freeze(merged);
}

/** Load core English files. Vite replaces `import.meta.glob` at build time. */
export async function loadEnglish(): Promise<Pack> {
  const modules = import.meta.glob('../../locales/en/*.json') as Record<string, () => Promise<JsonModule>>;
  return loadEnglishFromModules(modules);
}

export function buildPseudo(english: Pack): Pack {
  return Object.freeze(pseudoPack(english));
}

/** Fetch a plugin pack from the translations route. */
export async function loadPluginPack(
  fetchJson: (path: string) => Promise<{ strings: Pack }>,
  plugin: string,
  locale: string,
): Promise<Pack> {
  const body = await fetchJson(`/api/admin/translations/${encodeURIComponent(plugin)}/${encodeURIComponent(locale)}`);
  return Object.freeze({ ...body.strings });
}
