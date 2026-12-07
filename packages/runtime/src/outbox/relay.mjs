// Relay: claims due events scope by scope and hands each to the subscribers that have not handled it yet.
import { nowIso } from '../store/normalize.mjs';
import { listScopes } from '../tenancy/default-scope.mjs';
import { normalizeScope, runScoped } from '../tenancy/scope.mjs';

export function createRelay({
  store,
  outbox,
  events,
  runnerId,
  log,
  clock = () => new Date(),
  scopes = () => listScopes(store),
  batch,
}) {
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null;
  let busy = false;
  let inFlight = Promise.resolve();

  async function handled(scope, id) {
    const rows = await runScoped(store, scope, (tx) =>
      tx.all('SELECT subscriber FROM processed_events WHERE event_id = ?', [id]),
    );
    return new Set(rows.map((row) => row.subscriber));
  }

  async function remember(scope, id, subscribers) {
    await runScoped(store, scope, async (tx) => {
      for (const subscriber of subscribers) {
        await tx.run(
          `INSERT INTO processed_events (tenant_id, store_id, subscriber, event_id, processed_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, store_id, subscriber, event_id) DO NOTHING`,
          [scope.tenant, scope.store, subscriber, id, nowIso(clock())],
        );
      }
    });
  }

  async function deliverOne(scope, row) {
    const skip = await handled(scope, row.id);
    const envelope = {
      name: row.name,
      payload: JSON.parse(row.payload_json),
      source: row.source,
      emitted_at: row.created_at,
    };
    let result;
    try {
      // SQLite has no row-level security, so the platform pass can claim a store row: the row says whose it is.
      const rowScope = normalizeScope({ tenant: row.tenant_id, store: row.store_id });
      result = await events.deliver(envelope, { skip, scope, rowScope });
      if (result.delivered.length > 0) await remember(scope, row.id, result.delivered);
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
          ? error.code
          : 'relay_error';
      const { dead } = await outbox.fail(scope, row, code, runnerId);
      return dead ? 'dead' : 'retry';
    }
    if (result.failed.length > 0) {
      const { dead } = await outbox.fail(scope, row, result.failed[0].code, runnerId);
      return dead ? 'dead' : 'retry';
    }
    try {
      await outbox.complete(scope, row.id, runnerId);
      return 'done';
    } catch (error) {
      log.warn('outbox_complete_failed', {
        event: row.name,
        code: /** @type {{ code?: string }} */ (error)?.code ?? 'complete_error',
      });
      return 'completion_retry';
    }
  }

  async function runTick() {
    const totals = { claimed: 0, done: 0, retry: 0, dead: 0, errors: 0, completion_retry: 0 };
    for (const scope of await scopes()) {
      const before = await outbox.counts(scope).catch(() => ({ blocked: 0 }));
      if ((before.blocked ?? 0) > 0) {
        log.warn('outbox_entity_blocked', { blocked: before.blocked });
      }
      const rows = await outbox.claim(scope, runnerId, batch);
      totals.claimed += rows.length;
      for (const row of rows) {
        try {
          const outcome = await deliverOne(scope, row);
          totals[outcome] = (totals[outcome] ?? 0) + 1;
        } catch (error) {
          totals.errors += 1;
          log.warn('outbox_relay_failed', {
            event: row.name,
            code: /** @type {{ code?: string }} */ (error)?.code ?? 'relay_error',
          });
          await outbox.fail(scope, row, 'relay_error', runnerId).catch(() => undefined);
        }
      }
    }
    return totals;
  }

  function tick() {
    const next = inFlight.then(runTick, runTick);
    inFlight = next.catch(() => undefined);
    return next;
  }

  function start(intervalMs = 500) {
    if (timer !== null) return;
    timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        await tick();
      } catch (error) {
        log.warn('outbox_tick_failed', {
          code: /** @type {{ code?: string }} */ (error)?.code ?? 'tick_error',
        });
      } finally {
        busy = false;
      }
    }, intervalMs);
    timer.unref?.();
  }

  async function stop() {
    if (timer !== null) clearInterval(timer);
    timer = null;
    while (busy) await new Promise((resolve) => setTimeout(resolve, 10));
    await inFlight;
  }

  return { tick, start, stop };
}
