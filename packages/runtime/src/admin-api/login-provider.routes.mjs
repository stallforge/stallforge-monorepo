// Login-provider status, confirmed swap, and identity-link admin routes.

import { AuthError, toHttpError } from '../auth/errors.mjs';
import { createIdentityLinks } from '../auth/identity-links.mjs';
import { createProviderSwitch } from '../auth/provider-switch.mjs';
import { actorOf, guarded } from '../http/admin-support.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { PLATFORM_SCOPE } from '../tenancy/scope.mjs';

const text = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });
const stages = STAGES.filter((stage) => stage !== 'setup');
const policy = { permission: 'security:write' };

function switchOf(get) {
  const bag = get();
  if (bag.providerSwitch) return bag.providerSwitch;
  const identityLinks = bag.identityLinks ?? createIdentityLinks({});
  return createProviderSwitch({
    store: bag.store,
    settings: bag.settings,
    audit: bag.audit,
    identityLinks,
    clock: bag.clock,
    authorize: bag.rbac?.authorize ?? null,
    listEligible: bag.listEligibleLoginProviders ?? (async () => []),
  });
}

function linksOf(get) {
  return get().identityLinks ?? createIdentityLinks({});
}

function withAuthErrors(fn) {
  return guarded(async (ctx) => {
    try {
      return await fn(ctx);
    } catch (error) {
      if (error instanceof AuthError) {
        const http = toHttpError(error);
        if (error.details) http.details = { ...http.details, ...error.details };
        throw http;
      }
      throw error;
    }
  });
}

export function createRoutes(get) {
  return [
    defineRoute({
      method: 'GET',
      path: '/api/auth/login-provider',
      stages,
      policy,
      handler: withAuthErrors(async () => {
        const status = await switchOf(get).status();
        return { body: status };
      }),
    }),
    defineRoute({
      method: 'PUT',
      path: '/api/auth/login-provider',
      stages,
      policy,
      idempotency: 'required',
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['confirm'],
          properties: {
            provider: { type: ['string', 'null'], maxLength: 200 },
            confirm: { type: 'boolean' },
          },
        },
      },
      handler: withAuthErrors(async (ctx) => {
        const result = await switchOf(get).applySwitch({
          provider: ctx.body.provider ?? null,
          confirm: ctx.body.confirm,
          actor: actorOf(ctx),
          requestId: ctx.requestId,
        });
        return { body: result };
      }),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/auth/login-provider/links',
      stages,
      policy,
      handler: withAuthErrors(async () => {
        const rows = await linksOf(get).listFor(get().store);
        return {
          body: {
            links: rows.map((row) => ({
              id: row.id,
              identity_id: row.identityId,
              provider: row.provider,
              subject: row.subject,
              email_at_link: row.emailAtLink,
              linked_by: row.linkedBy,
              created_at: row.createdAt,
            })),
          },
        };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/auth/login-provider/links',
      stages,
      policy,
      idempotency: 'required',
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['identity_id', 'provider', 'subject'],
          properties: {
            identity_id: text(64),
            provider: text(200),
            subject: text(500),
            email_at_link: { type: 'string', maxLength: 320 },
            tenant_id: { type: 'string', maxLength: 64 },
          },
        },
      },
      handler: withAuthErrors(async (ctx) => {
        const { store, audit } = get();
        const links = linksOf(get);
        // Refuse a link that points at an identity outside this instance scope of the table.
        const identity = await store.get('SELECT id FROM identities WHERE id = ?', [ctx.body.identity_id]);
        if (identity === null) throw new HttpError('not_found', 'The identity does not exist.');
        // Cross-tenant: identity_links rows are platform-scoped; a foreign tenant id in the body is not accepted.
        if (ctx.body.tenant_id !== undefined && ctx.body.tenant_id !== PLATFORM_SCOPE.tenant) {
          throw new HttpError('forbidden', 'A link may not target another tenant.', {
            details: { reason: 'cross_tenant' },
          });
        }
        const created = await store.transaction((tx) =>
          links.link(tx, {
            identityId: ctx.body.identity_id,
            provider: ctx.body.provider,
            subject: ctx.body.subject,
            emailAtLink: ctx.body.email_at_link ?? null,
            linkedBy: 'admin',
            actor: actorOf(ctx),
            requestId: ctx.requestId,
            audit,
          }),
        );
        return {
          status: 201,
          body: {
            id: created.id,
            identity_id: created.identityId,
            provider: created.provider,
            subject: created.subject,
          },
        };
      }),
    }),
    defineRoute({
      method: 'DELETE',
      path: '/api/auth/login-provider/links/:id',
      stages,
      policy,
      idempotency: 'required',
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['id'],
          properties: { id: text(64) },
        },
      },
      handler: withAuthErrors(async (ctx) => {
        const { store, audit } = get();
        const removed = await store.transaction((tx) =>
          linksOf(get).unlink(tx, {
            id: ctx.params.id,
            actor: actorOf(ctx),
            requestId: ctx.requestId,
            audit,
          }),
        );
        if (!removed) throw new HttpError('not_found', 'The link does not exist.');
        return { status: 204 };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the login-provider routes are not bound to the kernel');
});
