const ROLE = /^[a-z_][a-z0-9_]{0,62}$/;

/** Calls the postgres grant_runtime_role function through an owner-bound slot call. */
export async function grantRuntimeRole(ownerCall, roleName) {
  if (typeof roleName !== 'string' || !ROLE.test(roleName))
    throw new Error(`runtime role name "${String(roleName).slice(0, 40)}" is not valid`);
  const out = await ownerCall('query', {
    sql: 'SELECT grant_runtime_role(?) AS granted',
    params: [roleName],
    mode: 'one',
  });
  return Number(out.rows?.[0]?.granted ?? 0);
}
