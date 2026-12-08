// The bearer token lives in memory and in session storage under one key. Exactly one method returns it, `getToken`, and
// it is handed to `createApi` and to nothing else. Session storage ends with the tab.
export const TOKEN_KEY = 'admin.token';
export type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type SessionStore = {
  /** Loads the saved token into memory. True when one exists. */
  restore(): boolean;
  has(): boolean;
  set(token: string): void;
  /** Sign-out, a 401 and a failed restore all end here. */
  clear(): void;
  /** The only way out for the value. Pass it to `createApi({ getToken })` and nowhere else. */
  getToken(): string | null;
  subscribe(listener: () => void): () => void;
};

export function createSessionStore(storage: StorageLike): SessionStore {
  let token: string | null = null;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const safe = (action: () => void) => {
    try {
      action();
    } catch {
      /* storage can be full or blocked; the in-memory copy still works for this tab session */
    }
  };
  return {
    restore() {
      safe(() => {
        token = storage.getItem(TOKEN_KEY);
      });
      return token !== null && token !== '';
    },
    has: () => token !== null && token !== '',
    set(value) {
      token = value;
      safe(() => storage.setItem(TOKEN_KEY, value));
      emit();
    },
    clear() {
      const had = token !== null;
      token = null;
      safe(() => storage.removeItem(TOKEN_KEY));
      if (had) emit();
    },
    getToken: () => (token === '' ? null : token),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
