import { type InterpolateReport, interpolate } from './interpolate.ts';
import { resolvePlural } from './plural.ts';

export type Pack = Readonly<Record<string, string>>;
export type PackSet = { readonly user?: Pack; readonly instance?: Pack; readonly english: Pack };
export type ResolveMode = 'development' | 'production';

function missingMarker(key: string, mode: ResolveMode): string {
  return mode === 'development' ? `[[${key}]]` : key;
}

/** Per-key fallback: user pack, then instance default pack, then English. */
export function lookup(key: string, packs: PackSet): string | null {
  if (packs.user && Object.hasOwn(packs.user, key)) return packs.user[key] ?? null;
  if (packs.instance && Object.hasOwn(packs.instance, key)) return packs.instance[key] ?? null;
  if (Object.hasOwn(packs.english, key)) return packs.english[key] ?? null;
  return null;
}

function packHas(packs: PackSet, key: string): boolean {
  return lookup(key, packs) !== null;
}

export function t(
  key: string,
  packs: PackSet,
  params: Record<string, string | number> = {},
  locale = 'en',
  mode: ResolveMode = 'production',
): string {
  let resolvedKey = key;
  if (typeof params.count === 'number' && Number.isFinite(params.count)) {
    resolvedKey = resolvePlural(key, { has: (candidate) => packHas(packs, candidate) }, params.count, locale);
  }
  const raw = lookup(resolvedKey, packs);
  if (raw === null) return missingMarker(resolvedKey, mode);
  const report: InterpolateReport = { unknown: [] };
  return interpolate(raw, params, report);
}
