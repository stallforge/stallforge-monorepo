/** Pick a plural suffix using Intl.PluralRules (`_one`, `_other`, `_few`, …). */
export function pluralKey(base: string, count: number, locale = 'en'): string {
  const category = new Intl.PluralRules(locale).select(count);
  return `${base}_${category}`;
}

export function resolvePlural(
  base: string,
  packs: { has: (key: string) => boolean },
  count: number,
  locale = 'en',
): string {
  const preferred = pluralKey(base, count, locale);
  if (packs.has(preferred)) return preferred;
  const other = `${base}_other`;
  if (packs.has(other)) return other;
  return preferred;
}
