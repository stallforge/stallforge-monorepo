// Store-scoped customer sessions: stores only the tagged SHA-256 hash of the secret and builds sf_sid cookies.
import {
  buildClearCookie,
  buildSessionCookie,
  CUSTOMER_SESSION_COOKIE,
  CUSTOMER_SESSION_DEFAULT_TTL_SECONDS,
  createCustomerSessions,
  parseCustomerToken,
} from '../rbac/customer-session.mjs';
import { nowIso } from '../store/normalize.mjs';
import { normalizeScope, runScoped } from '../tenancy/scope.mjs';
import { readCookie } from './cookies.mjs';

const KEEP_REVOKED_MS = 7 * 86_400_000;

export function createCustomerSessionStore({
  store: db,
  clock = () => new Date(),
  secure = true,
  sameSite = 'Lax',
  keepMs = null,
}) {
  const tokens = createCustomerSessions({ clock });
  const scoped = (tenant, store) => ({ tenant, store });

  async function issue({ tenant, store, customerId, ttlSeconds = CUSTOMER_SESSION_DEFAULT_TTL_SECONDS }) {
    const { token, record } = tokens.issue({ customer_id: customerId, ttl_seconds: ttlSeconds });
    await runScoped(db, scoped(tenant, store), (tx) =>
      tx.run(
        'INSERT INTO customer_sessions (id, tenant_id, store_id, customer_id, secret_hash, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [record.id, tenant, store, record.customer_id, record.secret_hash, nowIso(clock()), record.expires_at, null],
      ),
    );
    return {
      id: record.id,
      expiresAt: record.expires_at,
      setCookie: buildSessionCookie({ token, sameSite, secure, maxAgeSeconds: ttlSeconds }),
    };
  }

  async function resolve({ tenant, store, token }) {
    const parsed = parseCustomerToken(token);
    if (parsed === null) return null;
    const row = await runScoped(db, scoped(tenant, store), (tx) =>
      tx.get(
        'SELECT id, customer_id, secret_hash, expires_at, revoked_at FROM customer_sessions WHERE id = ? AND tenant_id = ? AND store_id = ?',
        [parsed.id, tenant, store],
      ),
    );
    if (row === null || row === undefined) return null;
    const actor = tokens.verify(token, row);
    return actor === null ? null : { ...actor, sessionId: row.id, scope: { tenant_id: tenant, store_id: store } };
  }

  async function authenticate({ headers, tenant, store }) {
    const token = readCookie(headers?.cookie, CUSTOMER_SESSION_COOKIE);
    if (token === null) return null;
    return resolve({ tenant, store, token });
  }

  async function revokeSession({ tenant, store, sessionId }) {
    if (typeof sessionId !== 'string' || sessionId === '') return 0;
    const done = await runScoped(db, scoped(tenant, store), (tx) =>
      tx.run(
        'UPDATE customer_sessions SET revoked_at = ? WHERE id = ? AND tenant_id = ? AND store_id = ? AND revoked_at IS NULL',
        [nowIso(clock()), sessionId, tenant, store],
      ),
    );
    return done.changes;
  }

  async function revokeCustomer({ tenant, store, customerId, exceptSessionId = null }) {
    if (typeof customerId !== 'string' || customerId === '') return 0;
    const now = nowIso(clock());
    const done = await runScoped(db, scoped(tenant, store), (tx) =>
      exceptSessionId !== null && exceptSessionId !== undefined
        ? tx.run(
            'UPDATE customer_sessions SET revoked_at = ? WHERE tenant_id = ? AND store_id = ? AND customer_id = ? AND id <> ? AND revoked_at IS NULL',
            [now, tenant, store, customerId, exceptSessionId],
          )
        : tx.run(
            'UPDATE customer_sessions SET revoked_at = ? WHERE tenant_id = ? AND store_id = ? AND customer_id = ? AND revoked_at IS NULL',
            [now, tenant, store, customerId],
          ),
    );
    return done.changes;
  }

  async function purge(scope) {
    const target = normalizeScope(scope);
    const now = clock();
    // keepMs holds an expired or revoked session for that long; without it an expired one goes at once.
    const expiredCutoff = nowIso(new Date(now.getTime() - (keepMs ?? 0)));
    const revokedCutoff = nowIso(new Date(now.getTime() - (keepMs ?? KEEP_REVOKED_MS)));
    const done = await runScoped(db, target, (tx) =>
      tx.run(
        'DELETE FROM customer_sessions WHERE tenant_id = ? AND store_id = ? AND (expires_at <= ? OR (revoked_at IS NOT NULL AND revoked_at <= ?))',
        [target.tenant, target.store, expiredCutoff, revokedCutoff],
      ),
    );
    return done.changes;
  }

  return {
    issue,
    resolve,
    authenticate,
    revokeSession,
    revokeCustomer,
    purge,
    clearCookie: () => buildClearCookie({ sameSite, secure }),
  };
}
