import type { Review } from './model.ts';

export type UploadSession = {
  fileName: string;
  fileBase64: string;
  review: Review;
};

let current: UploadSession | null = null;
const listeners = new Set<() => void>();

export function setUploadSession(session: UploadSession): void {
  current = session;
}

export function getUploadSession(): UploadSession | null {
  return current;
}

export function clearUploadSession(): void {
  current = null;
  for (const listener of listeners) listener();
}

/** Register a callback that runs when the session is cleared (for example on sign-out). */
export function onUploadSessionClear(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
