import { useSyncExternalStore } from 'react';

/** Local defaults until the preferences page loads the signed-in member's server answer. */
export type Preferences = {
  locale: string | null;
  theme: 'system' | 'light' | 'dark';
  density: 'comfortable' | 'compact';
  shortcuts: boolean;
};

const DEFAULTS: Preferences = {
  locale: null,
  theme: 'system',
  density: 'comfortable',
  shortcuts: true,
};

let current: Preferences = { ...DEFAULTS };
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

export function getPreferences(): Preferences {
  return current;
}

export function setPreferences(patch: Partial<Preferences>): void {
  current = { ...current, ...patch };
  emit();
}

export function subscribePreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePreference<K extends keyof Preferences>(key: K): Preferences[K] {
  return useSyncExternalStore(
    subscribePreferences,
    () => current[key],
    () => DEFAULTS[key],
  );
}
