// Baseline access decision: the superuser, or a permission held directly. The RBAC engine replaces it and must still
export const grantsAllow = (actor, permission) => Array.isArray(actor?.grants) && actor.grants.includes(permission);
export const defaultAuthorize = async (actor, permission) =>
  actor?.superuser === true || grantsAllow(actor, permission);
