import { buildPseudo, loadEnglish } from './load.ts';
import { type Pack, type PackSet, type ResolveMode, t as resolveT } from './resolve.ts';

export { applyLocale, dirOf } from './direction.ts';
export {
  compareText,
  formatDate,
  formatList,
  formatMoney,
  formatNumber,
  formatRelative,
  minorToDecimalString,
} from './format.ts';
export { interpolate } from './interpolate.ts';
export { buildPseudo, loadEnglish, loadEnglishFromModules, loadPluginPack } from './load.ts';
export { pluralKey, resolvePlural } from './plural.ts';
export { pseudoLocalize, pseudoPack } from './pseudo.ts';
export { lookup, t as resolveKey } from './resolve.ts';
export type { Pack, PackSet, ResolveMode };

type StoreState = {
  locale: string;
  packs: PackSet;
  mode: ResolveMode;
};

const state: StoreState = {
  locale: 'en',
  packs: { english: Object.freeze({}) },
  mode: 'production',
};

const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

type Snapshot = {
  locale: string;
  mode: ResolveMode;
  t: (key: string, params?: Record<string, string | number>) => string;
};

let snapshot: Snapshot = {
  locale: state.locale,
  mode: state.mode,
  t: (key, params = {}) => resolveT(key, state.packs, params, state.locale, state.mode),
};

function refreshSnapshot(): void {
  snapshot = {
    locale: state.locale,
    mode: state.mode,
    t: (key, params = {}) => resolveT(key, state.packs, params, state.locale, state.mode),
  };
  emit();
}

export function setLocale(locale: string): void {
  state.locale = locale;
  refreshSnapshot();
}

export function setPacks(packs: PackSet): void {
  state.packs = packs;
  refreshSnapshot();
}

export function setMode(mode: ResolveMode): void {
  state.mode = mode;
  refreshSnapshot();
}

export function getLocale(): string {
  return state.locale;
}

export function t(key: string, params: Record<string, string | number> = {}): string {
  return resolveT(key, state.packs, params, state.locale, state.mode);
}

export const i18n = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot(): Snapshot {
    return snapshot;
  },
};

/** Bootstrap English (and optional pseudo) packs for the current preference. */
export async function bootstrapI18n(preferenceLocale: string | null | undefined): Promise<void> {
  const english = await loadEnglish();
  const locale = preferenceLocale && preferenceLocale !== '' ? preferenceLocale : 'en';
  if (locale === 'en-XA') {
    setPacks({ english, user: buildPseudo(english) });
    setLocale('en-XA');
    setMode('development');
    return;
  }
  setPacks({ english });
  setLocale(locale);
}
