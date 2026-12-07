// SDK-facing sessions area for createHostAreas({ areas: { sessions } }).
import { CUSTOMER_SESSION_DEFAULT_TTL_SECONDS } from '../rbac/customer-session.mjs';
import { PLATFORM_SCOPE, TENANT_WIDE_STORE } from '../tenancy/scope.mjs';
import { bad, HostError } from './errors.mjs';

const CUSTOMER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MIN_TTL = 300;
const MAX_TTL = 2_592_000;

function exactKeys(input, allowed) {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw bad('sessions calls take one input object', 'bad_shape');
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw bad('unexpected field', 'bad_shape');
  }
}

function requireStoreScope(scope, plugin) {
  const where = scope(plugin);
  const valid =
    where !== null &&
    where !== undefined &&
    typeof where.tenant === 'string' &&
    where.tenant !== '' &&
    where.tenant !== PLATFORM_SCOPE.tenant &&
    typeof where.store === 'string' &&
    where.store !== '' &&
    where.store !== PLATFORM_SCOPE.store &&
    where.store !== TENANT_WIDE_STORE;
  if (!valid) throw new HostError('precondition_failed', 'customer sessions need a store scope');
  return where;
}

export function createSessionsArea({ sessions, audit, scope }) {
  return {
    async call(plugin, method, args) {
      if (method !== 'issue_customer' && method !== 'revoke_customer')
        throw new HostError('unknown_method', `method sessions.${String(method)} does not exist`);
      if (args.length !== 1) throw bad('sessions calls take one input object', 'bad_shape');
      const [input] = args;

      if (method === 'issue_customer') {
        exactKeys(input, ['customer_id', 'ttl_seconds']);
        if (typeof input.customer_id !== 'string' || !CUSTOMER_ID_RE.test(input.customer_id))
          throw bad('customer_id is not valid', 'bad_customer_id');
        const ttl = input.ttl_seconds ?? CUSTOMER_SESSION_DEFAULT_TTL_SECONDS;
        if (!Number.isInteger(ttl) || ttl < MIN_TTL || ttl > MAX_TTL)
          throw bad(`ttl_seconds must be an integer from ${MIN_TTL} to ${MAX_TTL}`, 'bad_ttl');
        const where = requireStoreScope(scope, plugin);
        const issued = await sessions.issue({
          tenant: where.tenant,
          store: where.store,
          customerId: input.customer_id,
          ttlSeconds: ttl,
        });
        await audit.recordNow({
          actor: { type: 'plugin', id: plugin },
          action: 'plugin.sessions.customer_issued',
          target: input.customer_id,
          outcome: 'success',
          details: { details: { session_id: issued.id } },
          scope: { tenantId: where.tenant, storeId: where.store },
        });
        return {
          session_id: issued.id,
          set_cookie: issued.setCookie,
          expires_at: issued.expiresAt,
        };
      }

      exactKeys(input, ['session_id', 'customer_id', 'except_session_id']);
      const hasSession = input.session_id !== undefined;
      const hasCustomer = input.customer_id !== undefined;
      if (hasSession === hasCustomer) throw bad('provide exactly one of session_id or customer_id', 'bad_shape');
      if (hasSession) {
        if (input.except_session_id !== undefined) throw bad('except_session_id requires customer_id', 'bad_shape');
        if (typeof input.session_id !== 'string' || !SESSION_ID_RE.test(input.session_id))
          throw bad('session_id is not valid', 'bad_shape');
      } else {
        if (typeof input.customer_id !== 'string' || !CUSTOMER_ID_RE.test(input.customer_id))
          throw bad('customer_id is not valid', 'bad_customer_id');
        if (
          input.except_session_id !== undefined &&
          (typeof input.except_session_id !== 'string' || !SESSION_ID_RE.test(input.except_session_id))
        ) {
          throw bad('except_session_id is not valid', 'bad_shape');
        }
      }

      const where = requireStoreScope(scope, plugin);
      const revoked = hasSession
        ? await sessions.revokeSession({
            tenant: where.tenant,
            store: where.store,
            sessionId: input.session_id,
          })
        : await sessions.revokeCustomer({
            tenant: where.tenant,
            store: where.store,
            customerId: input.customer_id,
            exceptSessionId: input.except_session_id,
          });
      await audit.recordNow({
        actor: { type: 'plugin', id: plugin },
        action: 'plugin.sessions.customer_revoked',
        target: hasSession ? input.session_id : input.customer_id,
        outcome: 'success',
        details: {
          details: {
            session_id: hasSession ? input.session_id : (input.except_session_id ?? null),
            revoked,
          },
        },
        scope: { tenantId: where.tenant, storeId: where.store },
      });
      return {
        revoked,
        clear_cookie: sessions.clearCookie(),
      };
    },
  };
}
