import { LIMITS } from './limits.mjs';

export const CORE_OWNED = Object.freeze(['LoginForm', 'PasswordChange', 'MfaEnrollment', 'SecretField']);

// Stub registry filled in by the green implementation.
export const COMPONENTS = Object.freeze({});

export function checkScreenTree(_tree, { limits: _limits = LIMITS } = {}) {
  return [{ path: '', message: 'not implemented' }];
}
