import type { Plain } from '#sdk';

export const fail = (code: string, message: string, details?: Plain) =>
  Object.assign(new Error(message), { code, ...(details === undefined ? {} : { details }) });

export function mapStatus(status: number): Error {
  if (status === 429) return fail('rate_limited', 'the email API is rate limiting; try again later');
  if (status === 401 || status === 403) return fail('not_configured', 'the email API refused the credentials');
  if (status === 409 || status >= 500) return fail('unavailable', 'the email API is busy or not available');
  return fail('bad_input', 'the email API refused the message');
}

export function mapHostError(error: unknown): Error | null {
  const code = (error as { code?: string })?.code;
  if (code === 'network_timeout' || code === 'network_failed') {
    return fail('unavailable', 'the email API is busy or not available');
  }
  if (code === 'secret_not_set') {
    return fail('not_configured', 'the email API key is not set');
  }
  return null;
}
