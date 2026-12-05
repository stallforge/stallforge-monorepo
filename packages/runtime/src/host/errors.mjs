// Errors the host areas throw. Every code is on the closed list; anything else a plugin or the store throws is mapped here
// so a plugin never sees an internal message.
import errorCodes from '#contracts/error-codes.json' with { type: 'json' };

const LISTED = new Set(errorCodes.codes.map((item) => item.code));
export const isListed = (code) => typeof code === 'string' && LISTED.has(code);

export class HostError extends Error {
  /** @param {string} code @param {string} message @param {object | null} [details] */
  constructor(code, message, details = null) {
    super(message);
    this.name = 'HostError';
    this.code = code;
    this.details = details;
  }
}

export const bad = (message, reason) => new HostError('bad_input', message, { reason });

/** A HostError passes. An error with a listed code (or a store error with a listed apiCode) keeps it. The rest is internal_error. */
export function toHostError(error) {
  if (error instanceof HostError) return error;
  const code = isListed(error?.code) ? error.code : isListed(error?.apiCode) ? error.apiCode : null;
  if (code !== null) return new HostError(code, String(error?.message ?? code).slice(0, 300), error?.details ?? null);
  return new HostError('internal_error', 'the host could not complete the call', null);
}
