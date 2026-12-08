// Staff and other actors: list, create with a one-time password, update, delete and role assignments.
import { randomBytes } from 'node:crypto';
import { toHttpError as authToHttp } from '../auth/errors.mjs';
import { prepareCredential } from '../auth/identities.mjs';
import { actorOf, guarded } from '../http/admin-support.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { toHttpError as rbacToHttp } from '../rbac/errors.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const ACTOR_TYPES = ['staff', 'team', 'api-key', 'partner'];
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const text = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });

const createBody = {
  type: 'object',
  additionalProperties: false,
  required: ['email', 'display_name'],
  properties: {
    email: text(320, 3),
    display_name: text(200, 1),
    role_ids: { type: 'array', maxItems: 10, items: { type: 'string', minLength: 1, maxLength: 64 } },
  },
};
const updateBody = {
  type: 'object',
  additionalProperties: false,
  properties: {
    display_name: text(200, 1),
    status: { type: 'string', enum: ['active', 'disabled'] },
  },
};
const assignBody = {
  type: 'object',
  additionalProperties: false,
  required: ['role_id'],
  properties: {
    role_id: text(64, 1),
    tenant_id: { type: ['string', 'null'], maxLength: 64 },
    store_id: { type: ['string', 'null'], maxLength: 64 },
  },
};

function oneTimePassword() {
  const bytes = randomBytes(20);
  let out = '';
  for (const byte of bytes) out += PASSWORD_ALPHABET[byte % PASSWORD_ALPHABET.length];
  return out;
}

const wrap = (fn) =>
  guarded(async (ctx) => {
    try {
      return await fn(ctx);
    } catch (error) {
      const mapped = rbacToHttp(error);
      if (mapped instanceof HttpError) throw mapped;
      const authMapped = authToHttp(error);
      if (authMapped instanceof HttpError) throw authMapped;
      throw error;
    }
  });

async function viewUser(store, actor, mfa = null) {
  const identity =
    actor.type === 'staff' ? await store.get('SELECT email FROM identities WHERE id = ?', [actor.id]) : null;
  const assignments = await store.all(
    `SELECT asg.id AS assignment_id, asg.role_id, asg.scope_key, asg.narrowing_json, r.name AS role_name
       FROM assignments asg
       JOIN roles r ON r.id = asg.role_id
      WHERE asg.actor_id = ?
      ORDER BY r.name, asg.scope_key`,
    [actor.id],
  );
  const sessions = await store.get(
    `SELECT
        (SELECT COUNT(*) FROM sessions WHERE identity_id = ? AND revoked_at IS NULL) AS n,
        (SELECT MAX(created_at) FROM sessions WHERE identity_id = ?) AS last_sign_in_at`,
    [actor.id, actor.id],
  );
  let mfaView = { enrolled: false, required: false, state: 'off' };
  if (mfa && actor.type === 'staff') {
    const status = await mfa.status(actor.id);
    mfaView = {
      enrolled: status.enrolled,
      required: status.required,
      state: status.state,
    };
  }
  return {
    id: actor.id,
    type: actor.type,
    display_name: actor.displayName,
    email: identity?.email ?? null,
    status: actor.status,
    roles: assignments.map((row) => ({
      assignment_id: row.assignment_id,
      role_id: row.role_id,
      role_name: row.role_name,
      scope: row.scope_key,
      narrowing: row.narrowing_json === null ? null : JSON.parse(row.narrowing_json),
    })),
    mfa: mfaView,
    last_sign_in_at: sessions?.last_sign_in_at ?? null,
    sessions: Number(sessions?.n ?? 0),
  };
}

export function createRoutes(get) {
  const read = { permission: 'actor:read' };
  const write = { permission: 'actor:write' };
  const assign = { permission: 'assignment:write' };
  return [
    defineRoute({
      method: 'GET',
      path: '/api/users',
      stages: afterSetup,
      policy: read,
      schema: {
        query: {
          type: 'object',
          additionalProperties: false,
          properties: {
            type: { type: 'string', enum: ACTOR_TYPES },
            limit: { type: 'string', pattern: '^[0-9]{1,3}$', maxLength: 3 },
            after: { type: 'string', maxLength: 64 },
          },
        },
      },
      coerceQuery: true,
      handler: wrap(async (ctx) => {
        const { rbac, store, mfa } = get();
        const type = ctx.query.type;
        const limit = Math.min(Math.max(Number(ctx.query.limit ?? 50), 1), 100);
        const after = ctx.query.after;
        const actors = await rbac.actors.list(store, type === undefined ? {} : { type });
        const newest = [...actors].sort(
          (a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || b.id.localeCompare(a.id),
        );
        let start = 0;
        if (after) {
          const index = newest.findIndex((actor) => actor.id === after);
          start = index >= 0 ? index + 1 : newest.length;
        }
        const page = newest.slice(start, start + limit);
        const users = [];
        for (const actor of page) users.push(await viewUser(store, actor, mfa));
        return {
          body: {
            users,
            next_after: page.length === limit ? page[page.length - 1].id : null,
          },
        };
      }),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/users/:id',
      stages: afterSetup,
      policy: read,
      handler: wrap(async (ctx) => {
        const { rbac, store, mfa } = get();
        const actor = await rbac.actors.get(store, ctx.params.id);
        if (actor === null) throw new HttpError('not_found', 'No such user.');
        return { body: await viewUser(store, actor, mfa) };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/users',
      stages: afterSetup,
      policy: write,
      idempotency: 'required',
      schema: { body: createBody },
      handler: wrap(async (ctx) => {
        const { auth, rbac, store, mfa } = get();
        const roleIds = ctx.body.role_ids ?? [];
        if (roleIds.length > 10) throw new HttpError('bad_input', 'at most 10 role ids are allowed');
        const password = oneTimePassword();
        const credential = await prepareCredential(password);
        const actor = actorOf(ctx);
        const identity = await rbac.tx(async (tx) => {
          const created = await auth.identities.create(tx, {
            email: ctx.body.email,
            displayName: ctx.body.display_name,
            actorType: 'staff',
            credential,
            actor,
            requestId: ctx.requestId,
          });
          for (const roleId of roleIds) {
            await rbac.actors.assign(tx, {
              actorId: created.id,
              roleId,
              actor,
              requestId: ctx.requestId,
            });
          }
          return created;
        });
        const user = await viewUser(store, await rbac.actors.get(store, identity.id), mfa);
        return { status: 201, body: { user, one_time_password: password } };
      }),
    }),
    defineRoute({
      method: 'PUT',
      path: '/api/users/:id',
      stages: afterSetup,
      policy: write,
      idempotency: 'required',
      schema: { body: updateBody },
      handler: wrap(async (ctx) => {
        const { auth, rbac, store, mfa } = get();
        const actor = actorOf(ctx);
        await rbac.tx(async (tx) => {
          const existing = await rbac.actors.get(tx, ctx.params.id);
          if (existing === null) throw new HttpError('not_found', 'No such user.');
          if (ctx.body.display_name !== undefined) {
            await tx.run('UPDATE actors SET display_name = ?, updated_at = ? WHERE id = ?', [
              ctx.body.display_name.trim(),
              new Date().toISOString(),
              ctx.params.id,
            ]);
            await tx.run('UPDATE identities SET display_name = ?, updated_at = ? WHERE id = ?', [
              ctx.body.display_name.trim(),
              new Date().toISOString(),
              ctx.params.id,
            ]);
          }
          if (ctx.body.status !== undefined) {
            await rbac.actors.setStatus(tx, {
              id: ctx.params.id,
              status: ctx.body.status,
              actor,
              requestId: ctx.requestId,
            });
            if (ctx.body.status === 'disabled') {
              await auth.identities.disable(tx, {
                identityId: ctx.params.id,
                actor,
                requestId: ctx.requestId,
              });
            }
          }
        });
        return { body: await viewUser(store, await rbac.actors.get(store, ctx.params.id), mfa) };
      }),
    }),
    defineRoute({
      method: 'DELETE',
      path: '/api/users/:id',
      stages: afterSetup,
      policy: write,
      idempotency: 'required',
      handler: wrap(async (ctx) => {
        const { auth, rbac } = get();
        const actor = actorOf(ctx);
        if (actor.id === ctx.params.id) throw new HttpError('conflict', 'You cannot remove your own account.');
        await rbac.tx(async (tx) => {
          const existing = await rbac.actors.get(tx, ctx.params.id);
          if (existing === null) throw new HttpError('not_found', 'No such user.');
          await auth.identities.disable(tx, {
            identityId: ctx.params.id,
            actor,
            requestId: ctx.requestId,
          });
          await rbac.actors.remove(tx, { id: ctx.params.id, actor, requestId: ctx.requestId });
        });
        return { status: 204, body: null };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/users/:id/assignments',
      stages: afterSetup,
      policy: assign,
      idempotency: 'required',
      schema: { body: assignBody },
      handler: wrap(async (ctx) => {
        const { rbac, store, mfa } = get();
        const actor = actorOf(ctx);
        const made = await rbac.tx((tx) =>
          rbac.actors.assign(tx, {
            actorId: ctx.params.id,
            roleId: ctx.body.role_id,
            tenantId: ctx.body.tenant_id ?? null,
            storeId: ctx.body.store_id ?? null,
            actor,
            requestId: ctx.requestId,
          }),
        );
        return {
          status: 201,
          body: {
            assignment_id: made.id,
            user: await viewUser(store, await rbac.actors.get(store, ctx.params.id), mfa),
          },
        };
      }),
    }),
    defineRoute({
      method: 'DELETE',
      path: '/api/users/:id/assignments/:assignmentId',
      stages: afterSetup,
      policy: assign,
      idempotency: 'required',
      handler: wrap(async (ctx) => {
        const { rbac, store, mfa } = get();
        const actor = actorOf(ctx);
        await rbac.tx(async (tx) => {
          const row = await tx.get('SELECT actor_id FROM assignments WHERE id = ?', [ctx.params.assignmentId]);
          if (row === null || row.actor_id !== ctx.params.id) throw new HttpError('not_found', 'No such assignment.');
          await rbac.actors.revokeAssignment(tx, {
            id: ctx.params.assignmentId,
            actor,
            requestId: ctx.requestId,
          });
        });
        return { body: await viewUser(store, await rbac.actors.get(store, ctx.params.id), mfa) };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the user routes are not bound to the kernel');
});
