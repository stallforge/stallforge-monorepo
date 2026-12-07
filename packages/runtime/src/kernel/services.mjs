// Kernel data-plane services: outbox, relay, queue, locks, cache, idempotency, numbers, limits and scope.
import { randomUUID } from 'node:crypto';
import { createAudit } from '../audit/audit.mjs';
import { createCustomerSessionStore } from '../auth/customer-sessions.mjs';
import { createMemoryCache } from '../cache/memory-cache.mjs';
import { createInboundArea } from '../host/inbound.mjs';
import { createSessionsArea } from '../host/sessions.mjs';
import { createClientIpResolver, createPublicLimiter } from '../http/public-limit.mjs';
import { createResponseCache } from '../http/response-cache.mjs';
import { createInboundEvents } from '../idempotency/inbound.mjs';
import { createIdempotency } from '../idempotency/store.mjs';
import { createNumbersArea } from '../numbers/area.mjs';
import { createNumbers } from '../numbers/series.mjs';
import { createOutbox } from '../outbox/outbox.mjs';
import { createRelay } from '../outbox/relay.mjs';
import { createSharedCache } from '../providers/cache-shared.mjs';
import { createJobTicks } from '../providers/job-ticks.mjs';
import { createLeaseLocks } from '../providers/lock.mjs';
import { createDatabaseQueue } from '../providers/queue.mjs';
import { createScopeResolver, listScopes } from '../tenancy/default-scope.mjs';
import { PLATFORM_SCOPE, TENANT_WIDE_STORE } from '../tenancy/scope.mjs';

const DAY_MS = 86_400_000;
const INBOUND_KEEP_MS = 7 * DAY_MS;
// A setting that is missing or not a whole number of days falls back to the default.
const daysToMs = (value, fallback) => (Number.isInteger(value) && value > 0 ? value : fallback) * DAY_MS;

/**
 * @param {{
 *   store: any,
 *   backendControl?: any,
 *   config: any,
 *   gate: { isHeld: (reason?: string) => boolean },
 *   scopeResolver?: any,
 *   clock?: () => Date,
 *   logger?: any,
 *   instanceId?: string,
 *   events?: any,
 *   audit?: any,
 * }} options
 */
export function createServices({
  store,
  backendControl = null,
  config,
  gate,
  scopeResolver = null,
  clock = () => new Date(),
  logger = null,
  instanceId = randomUUID(),
  events = null,
  audit = null,
}) {
  const resolver = scopeResolver ?? createScopeResolver({ store });
  const log = logger ?? { warn() {}, info() {}, error() {} };
  /** @type {any} */
  let liveEvents = events ?? { deliver: async () => ({ delivered: [], failed: [] }) };
  const outboxKeepMs = daysToMs(config.housekeepingOutboxDays, 7);
  const outbox = createOutbox({ store, clock, options: { keepDoneMs: outboxKeepMs, keepProcessedMs: outboxKeepMs } });
  const jobTicks = createJobTicks({ store, runnerId: instanceId, clock, log });
  const queue = createDatabaseQueue({ store, clock });
  const locks = createLeaseLocks({ store, clock, scope: () => resolver.current() });
  const sharedCache = createSharedCache({
    cache: createMemoryCache({ clock: () => clock().getTime() }),
    store,
    instanceId,
    clock,
    pollMs: config.cachePollMs ?? 1000,
    log,
  });
  const responseCache = createResponseCache({
    cache: sharedCache,
    clock: () => clock().getTime(),
  });
  /** @type {null | (() => void)} */
  let unwatchEvents = null;
  const idempotency = createIdempotency({
    store,
    clock,
    scope: () => resolver.current(),
    keepMs: daysToMs(config.housekeepingIdempotencyDays, 7),
  });
  const inbound = createInboundEvents({ store, clock, scope: () => resolver.current() });
  const numbers = createNumbers({ store, clock });
  const publicLimiter = createPublicLimiter({
    capacity: config.publicRateLimitMax ?? 120,
    perSecond: config.publicRateLimitPerSecond ?? 20,
    clock: () => clock().getTime(),
  });
  const clientIp = createClientIpResolver({ trustedProxies: config.trustedProxies ?? [] });
  // After an event was delivered (so its data is committed), tell CDN plugins which cached routes are stale.
  async function announcePurge(name, scope) {
    if (name === 'cache.purge_requested' || !scope || scope.tenant === PLATFORM_SCOPE.tenant) return;
    const tags = responseCache.tagsFor(name);
    if (tags.length === 0) return;
    await outbox.append(null, {
      name: 'cache.purge_requested',
      payload: { tags: tags.slice(0, 50), source_event: name },
      source: 'core',
      scope,
    });
  }
  const relay = createRelay({
    store,
    outbox,
    events: {
      deliver: async (envelope, opts) => {
        const deliverScope = opts?.scope;
        const run = () => liveEvents.deliver(envelope, opts);
        const result =
          deliverScope && typeof resolver.run === 'function' ? await resolver.run(deliverScope, run) : await run();
        if (result.failed.length === 0) {
          await announcePurge(envelope.name, opts?.rowScope ?? deliverScope).catch((error) => {
            log.warn('cache_purge_announce_failed', {
              event: envelope.name,
              code: /** @type {{ code?: string }} */ (error)?.code ?? 'failed',
            });
          });
        }
        return result;
      },
    },
    runnerId: instanceId,
    log,
    clock,
    batch: 50,
    scopes: async () => {
      try {
        return await listScopes(store);
      } catch {
        return [PLATFORM_SCOPE, resolver.current()];
      }
    },
  });

  // Host data on SQLite stores null/null for the platform scope (scope_key "platform").
  // The resolver's PLATFORM_SCOPE uses the sentinel strings "platform"/"platform" for outbox/RLS.
  const scopeSupplier = (_plugin) => {
    const current = resolver.current();
    if (current.tenant === PLATFORM_SCOPE.tenant && current.store === PLATFORM_SCOPE.store) {
      return { tenant: null, store: null };
    }
    return {
      tenant: current.tenant,
      store: current.store === TENANT_WIDE_STORE ? null : current.store,
    };
  };
  const requestScope = () => resolver.current();
  const allowRun = () => !gate.isHeld();
  const sessionAudit = audit ?? createAudit({ store, clock });
  const secureCustomerCookie = (() => {
    if (typeof config?.publicUrl !== 'string' || config.publicUrl === '') return true;
    try {
      return new URL(config.publicUrl).protocol === 'https:';
    } catch {
      return true;
    }
  })();
  const customerSessions = createCustomerSessionStore({
    store,
    clock,
    secure: secureCustomerCookie,
    keepMs: daysToMs(config.housekeepingSessionDays, 30),
  });

  const hostOptions = {
    outbox,
    tickLock: (input) => jobTicks.claim(input),
    areas: {
      numbers: createNumbersArea({ numbers, scope: scopeSupplier }),
      inbound: createInboundArea({ inbound }),
      sessions: createSessionsArea({ sessions: customerSessions, audit: sessionAudit, scope: scopeSupplier }),
    },
    allowRun,
  };

  let lastRunAt = 0;
  const runEveryMs = (Number.isInteger(config.housekeepingRunMinutes) ? config.housekeepingRunMinutes : 60) * 60_000;
  // Only operational tables are named here. Plugins prune their own tables when they receive housekeeping.run.
  const housekeeping = {
    // Sends housekeeping.run once per store per interval; on PostgreSQL only the process that wins the tick sends it.
    async housekeepingRun() {
      const nowMs = clock().getTime();
      if (nowMs - lastRunAt < runEveryMs) return 0;
      lastRunAt = nowMs;
      const won = await jobTicks.claim({
        job: 'core.housekeeping.run',
        schedule: { every_ms: runEveryMs },
        dueAt: nowMs,
      });
      if (!won) return 0;
      const at = clock().toISOString();
      let sent = 0;
      for (const scope of await listScopes(store).catch(() => [])) {
        if (scope.tenant === PLATFORM_SCOPE.tenant) continue;
        await outbox.append(null, { name: 'housekeeping.run', payload: { at }, source: 'core', scope });
        sent += 1;
      }
      return sent;
    },
    async outboxPrune() {
      const scopes = await listScopes(store).catch(() => [PLATFORM_SCOPE]);
      let total = 0;
      for (const scope of scopes) {
        const result = await outbox.prune(scope);
        total += (result?.events ?? 0) + (result?.processed ?? 0);
      }
      return total;
    },
    async idempotencyPurge() {
      const scopes = await listScopes(store).catch(() => [PLATFORM_SCOPE]);
      let total = 0;
      for (const scope of scopes) total += await idempotency.purge(scope);
      return total;
    },
    async inboundPurge() {
      return inbound.purge(INBOUND_KEEP_MS);
    },
    async jobTickPrune() {
      return jobTicks.prune();
    },
    async cacheInvalidationPrune() {
      if (store.kind !== 'postgres') return 0;
      const result = await store.run('DELETE FROM cache_invalidations WHERE created_at < ?', [
        new Date(clock().getTime() - 600_000).toISOString(),
      ]);
      return result.changes;
    },
    async customerSessionsPurge() {
      const scopes = await listScopes(store).catch(() => [PLATFORM_SCOPE]);
      let total = 0;
      for (const scope of scopes) {
        total += await customerSessions.purge(scope);
      }
      return total;
    },
  };

  return {
    outbox,
    relay,
    jobTicks,
    queue,
    locks,
    sharedCache,
    responseCache,
    idempotency,
    inbound,
    numbers,
    customerSessions,
    publicLimiter,
    clientIp,
    hostOptions,
    requestScope,
    scopeSupplier,
    scopeResolver: resolver,
    housekeeping,
    instanceId,
    backendControl,
    bindEvents(next) {
      liveEvents = next;
      unwatchEvents?.();
      unwatchEvents = null;
      if (typeof next?.watch === 'function') {
        unwatchEvents = next.watch((envelope) => {
          void responseCache.handleEvent(envelope.name, envelope.scope).catch((error) => {
            log.warn('response_cache_invalidate_failed', {
              event: envelope.name,
              code: /** @type {{ code?: string }} */ (error)?.code ?? 'failed',
            });
          });
        });
      }
    },
  };
}
