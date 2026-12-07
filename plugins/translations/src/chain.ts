const TAG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/;

export type StoredTranslation = { locale: string; field: string; content: string };

export function canonicalLocale(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const [language = '', ...rest] = value.trim().split('-');
  const shaped = [
    language.toLowerCase(),
    ...rest.map((part) => {
      if (/^[A-Za-z]{2}$/.test(part)) return part.toUpperCase();
      if (/^[A-Za-z]{4}$/.test(part)) return `${part.slice(0, 1).toUpperCase()}${part.slice(1).toLowerCase()}`;
      return part.toLowerCase();
    }),
  ].join('-');
  return TAG.test(shaped) ? shaped : null;
}

/** Requested locale, its language, the store default, the default's language, then en. Inputs are canonical already. */
export function localeChain(requested: string | null, storeDefault: string | null): string[] {
  const chain: string[] = [];
  const add = (tag: string | null) => {
    if (tag !== null && !chain.includes(tag)) chain.push(tag);
  };
  const languageOf = (tag: string | null) => (tag === null ? null : (tag.split('-')[0] ?? null));
  add(requested);
  add(languageOf(requested));
  add(storeDefault);
  add(languageOf(storeDefault));
  add('en');
  return chain;
}

export function preferredLocale(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  const ranked = header
    .slice(0, 500)
    .split(',')
    .map((item, index) => {
      const [tag = '', ...params] = item.trim().split(';');
      const q = params.map((param) => /^\s*q=([0-9.]+)\s*$/.exec(param)?.[1]).find((found) => found !== undefined);
      const weight = q === undefined ? 1 : Number(q);
      return { tag: canonicalLocale(tag), weight: Number.isFinite(weight) ? weight : 0, index };
    })
    .filter((entry) => entry.tag !== null && entry.weight > 0);
  ranked.sort((a, b) => b.weight - a.weight || a.index - b.index);
  return ranked[0]?.tag ?? null;
}

export function resolveFields(chain: string[], rows: StoredTranslation[]) {
  const best = new Map<string, { rank: number; row: StoredTranslation }>();
  for (const row of rows) {
    const rank = chain.indexOf(row.locale);
    if (rank === -1) continue;
    const held = best.get(row.field);
    if (held === undefined || rank < held.rank) best.set(row.field, { rank, row });
  }
  const fields: Record<string, string> = {};
  const resolved_locales: Record<string, string> = {};
  const names = [...best.keys()].sort();
  for (const name of names) {
    const held = best.get(name);
    if (held === undefined) continue;
    fields[name] = held.row.content;
    resolved_locales[name] = held.row.locale;
  }
  return { fields, resolved_locales };
}
