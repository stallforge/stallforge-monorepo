// Policies that may only be held at platform scope. Tenants enable and configure plugins; they never install code.
import { policyMatches } from './policy.mjs';

export const PLATFORM_ONLY = Object.freeze([
  'plugin:install',
  'system:maintenance',
  'system:migrate',
  'tenant:write',
  'security:write',
]);

/** Returns the platform-only policies covered by `policies`, expanding wildcards such as `plugin:*`. */
export function platformOnlyIn(policies) {
  const held = Array.isArray(policies) ? policies : [];
  return PLATFORM_ONLY.filter((needed) => held.some((policy) => policyMatches(policy, needed)));
}

/**
 * Lists assignments that already hold a platform-only policy outside platform scope.
 * Existing rows are not changed at boot; operators clear them from the Health page.
 */
export async function findPlatformOnlyViolations(reader) {
  const rows = await reader.all(
    `SELECT asg.id AS assignment_id, asg.actor_id, asg.role_id, asg.scope_key, r.name AS role_name, rp.policy
       FROM assignments asg
       JOIN roles r ON r.id = asg.role_id
       JOIN role_policies rp ON rp.role_id = asg.role_id
      WHERE asg.scope_key != 'platform'
      ORDER BY asg.id, rp.policy`,
  );
  const byAssignment = new Map();
  for (const row of rows) {
    const hit = platformOnlyIn([row.policy]);
    if (hit.length === 0) continue;
    let entry = byAssignment.get(row.assignment_id);
    if (entry === undefined) {
      entry = {
        assignment_id: row.assignment_id,
        actor_id: row.actor_id,
        role_id: row.role_id,
        role_name: row.role_name,
        scope: row.scope_key,
        policies: [],
      };
      byAssignment.set(row.assignment_id, entry);
    }
    for (const policy of hit) {
      if (!entry.policies.includes(policy)) entry.policies.push(policy);
    }
  }
  return [...byAssignment.values()].map((entry) => ({
    ...entry,
    policies: entry.policies.sort(),
  }));
}
