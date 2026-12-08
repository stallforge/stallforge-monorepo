export type SessionRow = {
  id: string;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  address: string | null;
  device: string | null;
  current: boolean;
};

/** Current session first, then newest activity first. Ties keep the server order. */
export function orderSessions(rows: readonly SessionRow[]): SessionRow[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort(
      (a, b) =>
        Number(b.row.current) - Number(a.row.current) ||
        Date.parse(b.row.last_seen_at) - Date.parse(a.row.last_seen_at) ||
        a.index - b.index,
    )
    .map((x) => x.row);
}

/** The server sends a short device text. The page shows it as plain text only and never trusts its shape. */
export function deviceLabel(device: string | null, unknown: string): string {
  if (device === null) return unknown;
  const clean = device
    .replace(new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}<>]`, 'g'), '')
    .trim()
    .slice(0, 80);
  return clean === '' ? unknown : clean;
}

export const othersCount = (rows: readonly SessionRow[]): number => rows.filter((r) => !r.current).length;

// ---- Enrollment machine ----
export type EnrollStep = 'intro' | 'key' | 'confirm' | 'recovery' | 'done';
export type EnrollError = 'bad_code' | 'expired' | 'limited' | 'network';
export type EnrollState = {
  step: EnrollStep;
  setup: { secret: string; uri: string; account: string } | null;
  recovery: readonly string[] | null;
  saved: boolean;
  error: EnrollError | null;
};
export type EnrollEvent =
  | { type: 'start' }
  | { type: 'begun'; status: number; body: unknown }
  | { type: 'show-confirm' }
  | { type: 'confirmed'; status: number; body: unknown }
  | { type: 'saved'; value: boolean }
  | { type: 'finish' }
  | { type: 'reset' };

export const initialEnroll: EnrollState = { step: 'intro', setup: null, recovery: null, saved: false, error: null };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const failure = (status: number): EnrollError =>
  status === 429
    ? 'limited'
    : status === 410 || status === 408
      ? 'expired'
      : status === 400 || status === 401
        ? 'bad_code'
        : 'network';

/** Total over every server shape. A shape it does not know keeps the step and sets `network`. */
export function nextEnroll(state: EnrollState, event: EnrollEvent): EnrollState {
  switch (event.type) {
    case 'reset':
      return initialEnroll;
    case 'start':
      return state.step === 'intro' ? { ...state, error: null } : state;
    case 'begun': {
      const b = event.body;
      if (event.status === 200 && isRecord(b) && typeof b.secret === 'string' && typeof b.otpauth_uri === 'string') {
        return {
          ...state,
          step: 'key',
          error: null,
          setup: { secret: b.secret, uri: b.otpauth_uri, account: typeof b.account === 'string' ? b.account : '' },
        };
      }
      return { ...state, error: failure(event.status) };
    }
    case 'show-confirm':
      return state.step === 'key' ? { ...state, step: 'confirm', error: null } : state;
    case 'confirmed': {
      const b = event.body;
      if (
        event.status === 200 &&
        isRecord(b) &&
        Array.isArray(b.recovery_codes) &&
        b.recovery_codes.every((c) => typeof c === 'string')
      ) {
        // The secret is dropped here. Only the recovery codes stay in state, until the member confirms they are saved.
        return {
          ...state,
          step: 'recovery',
          setup: null,
          recovery: b.recovery_codes as string[],
          error: null,
          saved: false,
        };
      }
      return { ...state, error: failure(event.status) };
    }
    case 'saved':
      return state.step === 'recovery' ? { ...state, saved: event.value } : state;
    case 'finish':
      // Done enables only after the saved confirmation. The codes leave state on completion.
      return state.step === 'recovery' && state.saved ? { ...initialEnroll, step: 'done' } : state;
  }
}

// ---- Recovery codes ----
/** Shows ten characters as xxxxx-xxxxx. A value that already has a hyphen is kept. */
export function groupCode(raw: string): string {
  const s = raw.trim();
  return /^[a-z0-9]{10}$/i.test(s) ? `${s.slice(0, 5)}-${s.slice(5)}` : s;
}

export function recoveryText(codes: readonly string[], account: string, title: string): string {
  return `${title}\n${account}\n\n${codes.map(groupCode).join('\n')}\n`;
}

/** The URL is revoked right after the click so the text does not stay reachable. `urlApi` is injected for tests. */
export function downloadOnce(
  text: string,
  urlApi: { createObjectURL(blob: Blob): string; revokeObjectURL(url: string): void },
  click: (url: string) => void,
): void {
  const url = urlApi.createObjectURL(new Blob([text], { type: 'text/plain' }));
  try {
    click(url);
  } finally {
    urlApi.revokeObjectURL(url);
  }
}
