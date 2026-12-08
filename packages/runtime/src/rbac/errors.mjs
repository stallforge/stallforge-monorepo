import { HttpError } from '../http/errors.mjs';

export class RbacError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RbacError';
    this.code = code;
  }
}

const API_CODE = Object.freeze({
  rbac_invalid: 'bad_input',
  rbac_exists: 'conflict',
  rbac_not_found: 'not_found',
  rbac_immutable: 'precondition_failed',
  rbac_last_superuser: 'precondition_failed',
  rbac_in_use: 'precondition_failed',
  rbac_forbidden: 'forbidden',
  rbac_platform_only: 'conflict',
  rbac_self_lockout: 'conflict',
});

export const toHttpError = (error) =>
  error instanceof RbacError ? new HttpError(API_CODE[error.code] ?? 'internal_error', error.message) : error;
