// Role list, create, edit and delete for the admin Users and roles pages.
import { actorOf, guarded } from '../http/admin-support.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { toHttpError } from '../rbac/errors.mjs';
import { parsePolicy } from '../rbac/policy.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const text = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });
const roleBody = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'policies'],
  properties: {
    name: text(64, 2),
    description: text(500, 0),
    policies: {
      type: 'array',
      maxItems: 500,
      items: { type: 'string', minLength: 3, maxLength: 120 },
    },
  },
};

const wrap = (fn) =>
  guarded(async (ctx) => {
    try {
      return await fn(ctx);
    } catch (error) {
      throw toHttpError(error);
    }
  });

async function unknownPolicies(store, policies) {
  const unknown = [];
  for (const policy of policies) {
    if (parsePolicy(policy) === null) unknown.push(policy);
    else if ((await store.get('SELECT policy FROM policy_registry WHERE policy = ?', [policy])) === null)
      unknown.push(policy);
  }
  return unknown;
}

function viewRole(role, userCount = 0) {
  return {
    id: role.id,
    name: role.name,
    description: role.description,
    is_system: role.isSystem === true,
    require_mfa: role.requireMfa === true,
    policies: role.policies,
    user_count: userCount,
  };
}

async function userCounts(store) {
  const rows = await store.all(`SELECT role_id, COUNT(DISTINCT actor_id) AS n FROM assignments GROUP BY role_id`);
  return new Map(rows.map((row) => [row.role_id, Number(row.n)]));
}

export function createRoutes(get) {
  const read = { permission: 'role:read' };
  const write = { permission: 'role:write' };
  return [
    defineRoute({
      method: 'GET',
      path: '/api/roles',
      stages: afterSetup,
      policy: read,
      handler: wrap(async () => {
        const { rbac, store } = get();
        const counts = await userCounts(store);
        const roles = await rbac.roles.list(store);
        return {
          body: {
            roles: roles.map((role) => viewRole(role, counts.get(role.id) ?? 0)),
          },
        };
      }),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/roles/:id',
      stages: afterSetup,
      policy: read,
      handler: wrap(async (ctx) => {
        const { rbac, store } = get();
        const role = await rbac.roles.get(store, ctx.params.id);
        if (role === null) throw new HttpError('not_found', 'No such role.');
        const counts = await userCounts(store);
        return { body: viewRole(role, counts.get(role.id) ?? 0) };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/roles',
      stages: afterSetup,
      policy: write,
      idempotency: 'required',
      schema: { body: roleBody },
      handler: wrap(async (ctx) => {
        const { rbac, store } = get();
        const policies = ctx.body.policies ?? [];
        const unknown = await unknownPolicies(store, policies);
        if (unknown.length > 0) throw new HttpError('bad_input', `unknown policies: ${unknown.join(', ')}`);
        const role = await rbac.tx((tx) =>
          rbac.roles.create(tx, {
            name: ctx.body.name,
            description: ctx.body.description ?? '',
            policies,
            actor: actorOf(ctx),
            requestId: ctx.requestId,
          }),
        );
        return { status: 201, body: viewRole(role, 0) };
      }),
    }),
    defineRoute({
      method: 'PUT',
      path: '/api/roles/:id',
      stages: afterSetup,
      policy: write,
      idempotency: 'required',
      schema: { body: roleBody },
      handler: wrap(async (ctx) => {
        const { rbac, store } = get();
        const policies = ctx.body.policies ?? [];
        const unknown = await unknownPolicies(store, policies);
        if (unknown.length > 0) throw new HttpError('bad_input', `unknown policies: ${unknown.join(', ')}`);
        try {
          const role = await rbac.tx((tx) =>
            rbac.roles.update(tx, {
              id: ctx.params.id,
              name: ctx.body.name,
              description: ctx.body.description ?? '',
              policies,
              actor: actorOf(ctx),
              requestId: ctx.requestId,
            }),
          );
          const counts = await userCounts(store);
          return { body: viewRole(role, counts.get(role.id) ?? 0) };
        } catch (error) {
          if (error?.code === 'rbac_immutable')
            throw new HttpError('conflict', 'The superuser role is fixed and cannot be edited.');
          throw error;
        }
      }),
    }),
    defineRoute({
      method: 'DELETE',
      path: '/api/roles/:id',
      stages: afterSetup,
      policy: write,
      idempotency: 'required',
      handler: wrap(async (ctx) => {
        const { rbac, store } = get();
        const used = await store.get('SELECT COUNT(*) AS n FROM assignments WHERE role_id = ?', [ctx.params.id]);
        const count = Number(used?.n ?? 0);
        try {
          await rbac.tx((tx) =>
            rbac.roles.remove(tx, {
              id: ctx.params.id,
              actor: actorOf(ctx),
              requestId: ctx.requestId,
            }),
          );
        } catch (error) {
          if (error?.code === 'rbac_immutable')
            throw new HttpError('conflict', 'The superuser role is fixed and cannot be deleted.');
          if (error?.code === 'rbac_in_use')
            throw new HttpError('conflict', `The role still has ${count} assignment(s); revoke them first.`);
          throw error;
        }
        return { status: 204, body: null };
      }),
    }),
    defineRoute({
      method: 'PUT',
      path: '/api/roles/:id/require-mfa',
      stages: afterSetup,
      policy: { permission: 'security:write' },
      idempotency: 'required',
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['required'],
          properties: { required: { type: 'boolean' } },
        },
      },
      handler: wrap(async (ctx) => {
        const { mfa, store } = get();
        if (!mfa) throw new HttpError('internal_error', 'MFA is not configured.');
        const role = await store.get('SELECT id FROM roles WHERE id = ?', [ctx.params.id]);
        if (role === null) throw new HttpError('not_found', 'No such role.');
        const result = await store.transaction((tx) =>
          mfa.setRoleRequirement(tx, ctx.params.id, ctx.body.required === true, {
            actor: actorOf(ctx),
            requestId: ctx.requestId,
          }),
        );
        return { body: result };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the role routes are not bound to the kernel');
});
