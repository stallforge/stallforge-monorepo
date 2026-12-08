// The connection chip and banner: online, retrying with a growing delay, offline. A pure step function; timers live in the shell.
export const BACKOFF_MS = [1000, 2000, 5000, 15000] as const;

export type ConnState =
  | { status: 'online'; restored: boolean } // `restored` is true for exactly one step after a recovery (the toast)
  | { status: 'retrying'; attempt: number; delayMs: number }
  | { status: 'offline' };
export type ConnEvent =
  | { type: 'request-ok' }
  | { type: 'request-failed' }
  | { type: 'browser-offline' }
  | { type: 'browser-online' }
  | { type: 'retry-now' };

export const INITIAL: ConnState = { status: 'online', restored: false };
const delayFor = (attempt: number) =>
  BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length) - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1];

export function nextConn(state: ConnState, event: ConnEvent): ConnState {
  switch (event.type) {
    case 'request-ok':
      return { status: 'online', restored: state.status !== 'online' };
    case 'request-failed': {
      if (state.status === 'offline') return state; // the browser already said so; no timer runs
      const attempt = state.status === 'retrying' ? state.attempt + 1 : 1;
      return { status: 'retrying', attempt, delayMs: delayFor(attempt) };
    }
    case 'browser-offline':
      return { status: 'offline' };
    case 'browser-online':
      return state.status === 'offline' ? { status: 'retrying', attempt: 1, delayMs: 0 } : state;
    case 'retry-now':
      return state.status === 'retrying' ? { ...state, delayMs: 0 } : state;
  }
}
