export type Theme = 'system' | 'light' | 'dark';
export type Density = 'comfortable' | 'compact';
export type Preferences = { locale: string | null; theme: Theme; density: Density; shortcuts: boolean };

export const resolveTheme = (theme: Theme, prefersDark: boolean): 'light' | 'dark' =>
  theme === 'system' ? (prefersDark ? 'dark' : 'light') : theme;

/** Optimistic change: the visible value changes now, and `revert` restores it when the save fails. */
export function change<K extends keyof Preferences>(
  current: Preferences,
  key: K,
  value: Preferences[K],
): { next: Preferences; revert: Preferences } {
  return { next: { ...current, [key]: value }, revert: current };
}

/** Language names come from the locale itself, so each member reads their own language name. */
export function languageLabel(code: string): string {
  try {
    return new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}
