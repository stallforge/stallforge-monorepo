// Domain failures of the identity code; route handlers turn them into codes from the closed API list.
import { HttpError } from '../http/errors.mjs';

export class AuthError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.details = details;
  }
}

const API_CODE = Object.freeze({
  auth_invalid_credentials: 'unauthenticated',
  auth_rate_limited: 'rate_limited',
  auth_password_policy: 'bad_input',
  auth_bad_input: 'bad_input',
  auth_token_invalid: 'bad_input',
  auth_identity_exists: 'conflict',
  auth_not_found: 'not_found',
  auth_guard: 'precondition_failed',
  auth_not_linked: 'forbidden',
  auth_provider_unavailable: 'unavailable',
  auth_confirmation_required: 'conflict',
  auth_no_local_admin: 'conflict',
});

export function toHttpError(error) {
  if (!(error instanceof AuthError)) return error;
  const details =
    error.details !== null && typeof error.details === 'object' && Object.keys(error.details).length > 0
      ? { ...error.details }
      : null;
  const options = {
    details,
    ...(error.details?.retryAfterSeconds === undefined
      ? {}
      : { headers: { 'retry-after': String(error.details.retryAfterSeconds) } }),
  };
  return new HttpError(API_CODE[error.code] ?? 'internal_error', error.message, options);
}
