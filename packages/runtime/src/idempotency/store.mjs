// The table store behind the route layer's idempotency hook. Rules: the idempotency protocol of the contracts package.
import crypto from 'node:crypto';
import { HttpError } from '../http/errors.mjs';
import { nowIso } from '../store/normalize.mjs';
import { normalizeScope, runScoped } from '../tenancy/scope.mjs';

export const TTL_MS = 86_400_000;
export const STALE_MS = 300_000;
const KEEP_HEADERS = new Set(['content-type', 'location', 'etag']);
const IDENTITY = 'tenant_id = ? AND store_id = ? AND caller = ? AND route = ? AND idem_key = ?';

// Only plain response parts are kept: no cookies and no credentials ever reach the table.
// One-time passwords are shown once; replays say they were already shown.
const storable = (result) => {
  let body = result.body;
  if (body !== null && typeof body === 'object' && !Array.isArray(body) && 'one_time_password' in body) {
    const { one_time_password: _drop, ...rest } = body;
    body = { ...rest, one_time_password_shown: true };
  }
  return {
    status: result.status,
    headers: Object.fromEntries(
      Object.entries(result.headers ?? {}).filter(([name]) => KEEP_HEADERS.has(name.toLowerCase())),
    ),
    ...(result.text !== undefined ? { text: result.text } : body !== undefined ? { body } : {}),
  };
};

export function createIdempotency({
  store,
  scope = () => ({ tenant: null, store: null }),
  clock = () => new Date(),
  ttlMs = TTL_MS,
  keepMs = ttlMs,
  staleMs = STALE_MS,
  retryAfterSeconds = 1,
}) {
  const at = () => nowIso(clock());
  const shifted = (ms) => nowIso(new Date(clock().getTime() + ms));
  const wait = () => ({ headers: { 'retry-after': String(retryAfterSeconds) } });

  async function decide(tx, identity, bodyHash, claim) {
    const row = await tx.get(
      `SELECT request_hash, state, result_json, started_at, expires_at, claim_id FROM idempotency_keys WHERE ${IDENTITY}`,
      identity,
    );
    if (row !== null) {
      const dead = row.state === 'completed' ? row.expires_at <= at() : row.started_at <= shifted(-staleMs);
      if (!dead) {
        if (row.request_hash !== bodyHash) return { kind: 'reuse' };
        if (row.state === 'in_flight') return { kind: 'in_flight' };
        return { kind: 'replay', result: JSON.parse(row.result_json) };
      }
      await tx.run(`DELETE FROM idempotency_keys WHERE ${IDENTITY} AND claim_id = ?`, [...identity, row.claim_id]);
    }
    await tx.run(
      'INSERT INTO idempotency_keys (tenant_id, store_id, caller, route, idem_key, request_hash, state, claim_id, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [...identity, bodyHash, 'in_flight', claim, at()],
    );
    return { kind: 'proceed' };
  }

  async function begin({ key, method, route, actor, bodyHash }) {
    const where = normalizeScope(scope());
    const identity = [where.tenant, where.store, actor?.id ?? 'anonymous', `${method} ${route}`, key];
    const claim = crypto.randomUUID();
    for (let pass = 0; pass < 3; pass += 1) {
      let outcome;
      try {
        outcome = await runScoped(store, where, (tx) => decide(tx, identity, bodyHash, claim));
      } catch (error) {
        if (/** @type {{ code?: string }} */ (error)?.code === 'store_unique') continue;
        throw error;
      }
      if (outcome.kind === 'reuse')
        throw new HttpError('idempotency_key_reuse', 'This key was used with a different request.');
      if (outcome.kind === 'in_flight')
        throw new HttpError('idempotency_in_flight', 'The first request with this key is still running.', wait());
      if (outcome.kind === 'replay') return { replay: outcome.result };
      return {
        complete: (result) =>
          runScoped(store, where, (tx) =>
            tx.run(
              `UPDATE idempotency_keys SET state = 'completed', result_json = ?, completed_at = ?, expires_at = ? WHERE ${IDENTITY} AND claim_id = ? AND state = 'in_flight'`,
              [JSON.stringify(storable(result)), at(), shifted(ttlMs), ...identity, claim],
            ),
          ),
        release: () =>
          runScoped(store, where, (tx) =>
            tx.run(`DELETE FROM idempotency_keys WHERE ${IDENTITY} AND claim_id = ?`, [...identity, claim]),
          ),
      };
    }
    throw new HttpError('idempotency_in_flight', 'The same key is being used right now.', wait());
  }

  async function purge(forScope = scope()) {
    return runScoped(store, normalizeScope(forScope), async (tx) => {
      // The replay window (ttlMs) is checked in decide(); keepMs only decides when a finished row is deleted.
      const done = await tx.run("DELETE FROM idempotency_keys WHERE state = 'completed' AND completed_at <= ?", [
        shifted(-Math.max(keepMs, ttlMs)),
      ]);
      const stale = await tx.run("DELETE FROM idempotency_keys WHERE state = 'in_flight' AND started_at <= ?", [
        shifted(-staleMs),
      ]);
      return done.changes + stale.changes;
    });
  }

  return { begin, purge };
}
