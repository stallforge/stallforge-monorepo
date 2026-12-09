import { useCallback, useSyncExternalStore } from 'react';
import { i18n } from '../i18n/index.ts';

// The whole hook: the translation store of the i18n module, read the React way. A language change re-renders every caller.
// VERIFY: `i18n` exposes `subscribe`, `getSnapshot` and a snapshot with a `t(key, params?)` function; the names follow the store the i18n module builds.
export const useT = () => useSyncExternalStore(i18n.subscribe, i18n.getSnapshot).t;

/**
 * Titles that come from data (the server navigation answer, a registered page, a plugin pack) are looked up by a key the
 * scanner cannot see. They pass through here so the one marker below covers them; a plugin key resolves from its own pack at run time.
 */
export function useNavLabel(): (key: string) => string {
  const t = useT();
  // Stable identity: Shell palette/effect deps include `label`; a fresh arrow every render would refetch forever.
  return useCallback((key: string) => t(key), [t]); // i18n-dynamic: nav.
}
