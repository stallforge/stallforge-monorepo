// Policy catalog for the admin role matrix, grouped by owner.
import { guarded } from '../http/admin-support.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');

export function createRoutes(get) {
  return [
    defineRoute({
      method: 'GET',
      path: '/api/policies',
      stages: afterSetup,
      policy: { permission: 'role:read' },
      handler: guarded(async () => {
        const { store } = get();
        const rows = await store.all(
          `SELECT policy, resource, operation, owner FROM policy_registry
            WHERE resource != '*' AND operation != '*'
            ORDER BY owner, resource, operation`,
        );
        const byOwner = new Map();
        for (const row of rows) {
          let owner = byOwner.get(row.owner);
          if (owner === undefined) {
            owner = { owner: row.owner, resources: new Map() };
            byOwner.set(row.owner, owner);
          }
          let resource = owner.resources.get(row.resource);
          if (resource === undefined) {
            resource = { resource: row.resource, operations: [] };
            owner.resources.set(row.resource, resource);
          }
          if (!resource.operations.includes(row.operation)) resource.operations.push(row.operation);
        }
        return {
          body: {
            owners: [...byOwner.values()].map((entry) => ({
              owner: entry.owner,
              resources: [...entry.resources.values()].map((resource) => ({
                resource: resource.resource,
                operations: [...resource.operations].sort(),
              })),
            })),
          },
        };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the policy catalog routes are not bound to the kernel');
});
