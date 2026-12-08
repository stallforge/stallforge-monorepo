const RTL = new Set(['ar', 'he', 'fa', 'ur']);

/** Return text direction for a locale code (`ar`, `he-IL`, …). */
export function dirOf(locale: string): 'rtl' | 'ltr' {
  const primary = locale.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  return RTL.has(primary) ? 'rtl' : 'ltr';
}

/** Set `lang` and `dir` on the document element by property assignment only. */
export function applyLocale(documentElement: { lang: string; dir: string }, locale: string): void {
  documentElement.lang = locale;
  documentElement.dir = dirOf(locale);
}
