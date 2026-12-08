// Paths an enroll-scoped (limited) session may reach before two-step verification is set up.
const ALLOWED = new Set([
  'POST /api/mfa/totp/begin',
  'POST /api/mfa/totp/confirm',
  'GET /api/mfa',
  'GET /api/auth/session',
  'GET /api/admin/session',
  'POST /api/auth/sign-out',
  'GET /api/admin/probe',
  // Own-session management stays reachable while a session is limited to enrollment.
  'GET /api/auth/sessions',
  'DELETE /api/auth/sessions/:id',
  'POST /api/auth/sessions/revoke-others',
]);

export function isAllowedWhileLimited(method, path) {
  const normalizedPath = String(path ?? '').split('?')[0];
  return ALLOWED.has(`${String(method ?? '').toUpperCase()} ${normalizedPath}`);
}
