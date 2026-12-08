// Admin read model for the audit log: filtered pages and a single-entry fetch.
import { AuditError } from '../audit/audit.mjs';
import { guarded } from '../http/admin-support.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const text = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });

function wrap(fn) {
  return guarded(async (ctx) => {
    try {
      return await fn(ctx);
    } catch (error) {
      if (error instanceof AuditError || error?.name === 'AuditError') {
        throw new HttpError('bad_input', error.message);
      }
      throw error;
    }
  });
}

function viewEntry(entry) {
  return {
    id: entry.id,
    at: entry.at,
    actor: entry.actor,
    action: entry.action,
    target: entry.target,
    scope: entry.scope,
    outcome: entry.outcome,
    details: entry.details,
    request_id: entry.requestId ?? null,
  };
}

export function createRoutes(get) {
  const read = { permission: 'audit:read' };
  return [
    defineRoute({
      method: 'GET',
      path: '/api/audit',
      stages: afterSetup,
      policy: read,
      idempotency: 'none',
      schema: {
        query: {
          type: 'object',
          additionalProperties: false,
          properties: {
            actor_id: text(200, 0),
            actor_type: text(40, 0),
            action_prefix: text(100, 0),
            target_prefix: text(300, 0),
            outcome: text(40, 0),
            from: text(40, 0),
            to: text(40, 0),
            before: text(200, 0),
            after: text(200, 0),
            limit: { type: 'string', pattern: '^[0-9]{1,3}$', maxLength: 3 },
          },
        },
      },
      handler: wrap(async (ctx) => {
        const { audit } = get();
        const limitRaw = ctx.query.limit;
        const limit = limitRaw === undefined || limitRaw === '' ? 50 : Number(limitRaw);
        if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
          throw new HttpError('bad_input', 'limit must be an integer from 1 to 200.');
        }
        const page = await audit.listPage({
          actorId: ctx.query.actor_id || undefined,
          actorType: ctx.query.actor_type || undefined,
          actionPrefix: ctx.query.action_prefix || undefined,
          targetPrefix: ctx.query.target_prefix || undefined,
          outcome: ctx.query.outcome || undefined,
          from: ctx.query.from || undefined,
          to: ctx.query.to || undefined,
          before: ctx.query.before || undefined,
          after: ctx.query.after || undefined,
          limit,
        });
        return {
          body: {
            entries: page.entries.map(viewEntry),
            next_before: page.next_before,
            prev_after: page.prev_after,
          },
        };
      }),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/audit/:id',
      stages: afterSetup,
      policy: read,
      idempotency: 'none',
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['id'],
          properties: { id: text(200) },
        },
      },
      handler: wrap(async (ctx) => {
        const { audit } = get();
        const entry = await audit.get(ctx.params.id);
        if (entry === null) throw new HttpError('not_found', 'Audit entry not found.');
        return { body: viewEntry(entry) };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the admin audit routes are not bound to the kernel');
});
