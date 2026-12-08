// Names come from the roles, users, jobs, audit and doctor routes.
export const PERMISSIONS = {
  roleRead: 'role:read',
  roleWrite: 'role:write',
  requireMfa: 'security:write',
  userRead: 'actor:read',
  userWrite: 'actor:write',
  assign: 'assignment:write',
  jobRead: 'job:read',
  auditRead: 'audit:read',
  healthRead: 'system:read',
} as const;
