/** Mirrors the platform-only policy list the server enforces. */
export const PLATFORM_ONLY = Object.freeze([
  'plugin:install',
  'system:maintenance',
  'system:migrate',
  'tenant:write',
  'security:write',
]);
