// Sign-in, second-factor verification and forced enrollment as one pure state machine. The server answers decide the
// step; a body that does not match any documented shape keeps the step and sets the error `network`. Nothing here stores
// a token or reads a header: the caller passes `status`, the parsed `body` and a parsed Retry-After.
export type Method = 'totp' | 'recovery';
export type SignInState =
  | {
      step: 'credentials';
      error?: 'bad_credentials' | 'locked' | 'ip_denied' | 'expired' | 'network';
      retryAfterSeconds?: number;
      address?: string;
    }
  | {
      step: 'verify';
      challenge: string;
      methods: readonly Method[];
      attempts: number;
      error?: 'bad_code' | 'locked' | 'network';
      retryAfterSeconds?: number;
    }
  | {
      step: 'enroll';
      setup?: { secret: string; uri: string; account: string };
      recovery?: readonly string[];
      error?: 'bad_code' | 'locked' | 'network';
      retryAfterSeconds?: number;
    }
  | { step: 'done' };
type Answer = { status: number; body: unknown; retryAfterSeconds?: number };
export type SignInEvent =
  | ({ type: 'answer' } & Answer) // POST /api/auth/sign-in
  | ({ type: 'code-answer' } & Answer) // POST /api/auth/mfa/verify
  | ({ type: 'enroll-answer' } & Answer) // POST /api/mfa/totp/begin and /confirm
  | { type: 'recovery-saved' }
  | { type: 'restart' };

export const INITIAL: SignInState = { step: 'credentials' };
/** The server kills a challenge after this many wrong codes (the account lock is separate). */
export const MAX_CODE_ATTEMPTS = 5;

const obj = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const str = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const detailsOf = (body: unknown) => obj(obj(obj(body).error).details);

export function next(state: SignInState, event: SignInEvent): SignInState {
  if (event.type === 'restart') return INITIAL;
  if (event.type === 'recovery-saved')
    return state.step === 'enroll' && state.recovery !== undefined ? { step: 'done' } : state;
  const body = obj(event.body);
  const wait = event.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: event.retryAfterSeconds };

  if (event.type === 'answer' && state.step === 'credentials') {
    if (event.status === 200) {
      const methods = Array.isArray(body.methods)
        ? body.methods.filter((m): m is Method => m === 'totp' || m === 'recovery')
        : [];
      const challenge = str(body.challenge);
      if (body.mfa_required === true && challenge !== undefined && methods.length > 0)
        return { step: 'verify', challenge, methods, attempts: 0 };
      if (obj(body.mfa).enroll_required === true || body.scope === 'enroll') return { step: 'enroll' };
      if (str(body.expires_at) !== undefined) return { step: 'done' };
      return { step: 'credentials', error: 'network' };
    }
    if (event.status === 401) return { step: 'credentials', error: 'bad_credentials' };
    if (event.status === 429) return { step: 'credentials', error: 'locked', ...wait };
    if (event.status === 403 && detailsOf(event.body).reason === 'ip_not_allowed') {
      const address = str(detailsOf(event.body).address);
      return { step: 'credentials', error: 'ip_denied', ...(address === undefined ? {} : { address }) };
    }
    return { step: 'credentials', error: 'network' };
  }

  if (event.type === 'code-answer' && state.step === 'verify') {
    if (event.status === 200 && str(body.expires_at) !== undefined) return { step: 'done' };
    if (event.status === 400 || event.status === 401) {
      // The server never says whether the challenge or the code was wrong, so a dead challenge shows as "expired" here.
      const attempts = state.attempts + 1;
      return attempts >= MAX_CODE_ATTEMPTS
        ? { step: 'credentials', error: 'expired' }
        : { ...state, attempts, error: 'bad_code' };
    }
    if (event.status === 429) return { ...state, error: 'locked', ...wait };
    return { ...state, error: 'network' };
  }

  if (event.type === 'enroll-answer' && state.step === 'enroll') {
    if (event.status === 200) {
      const secret = str(body.secret);
      const uri = str(body.otpauth_uri);
      if (secret !== undefined && uri !== undefined)
        return { step: 'enroll', setup: { secret, uri, account: str(body.account) ?? '' } };
      const codes = body.recovery_codes;
      if (Array.isArray(codes) && codes.length > 0 && codes.every((c) => typeof c === 'string'))
        return { step: 'enroll', recovery: codes as string[] };
      return { ...state, error: 'network' };
    }
    if (event.status === 400 || event.status === 401 || event.status === 422) return { ...state, error: 'bad_code' };
    if (event.status === 429) return { ...state, error: 'locked', ...wait };
    return { ...state, error: 'network' };
  }
  return state; // an answer that does not belong to the current step changes nothing
}

/** The bearer token a 200 answer carries (a full session or a limited enrollment one), or null. The view stores it, never the machine. */
export function tokenOf(status: number, body: unknown): string | null {
  return status === 200 ? (str(obj(body).token) ?? null) : null;
}
