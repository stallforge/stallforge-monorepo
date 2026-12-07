# Worker process

The worker runs background work in its own process: the outbox relay, scheduled plugin jobs, queue consumers, the shared cache invalidation poller, and housekeeping. The API process can keep doing that work itself (`jobs` = `inline`, the default), or hand it off (`jobs` = `worker`) once shared invalidation polling is on.

## Requirements

- PostgreSQL must be the active database (commerce after cutover).
- Shared cache invalidation polling must be on (`cache poll interval` above 0). Without it the worker refuses to start, and an API set to `jobs` `worker` is refused the same way.

## Moving jobs off the API

1. Set the jobs setting to `worker` for the API.
2. Start a worker: `docker compose --profile worker up`.

Both processes share the data volume. The worker must run on the same host as that volume because the SQLite boot anchor lives there.

## Reload and shutdown

When a plugin is activated or deactivated, the worker notices through a derived plugin epoch and reloads its plugin set in-process. After ten reloads it exits 0 so the supervisor starts a fresh process. SIGTERM stops claiming, finishes in-flight work, closes the health port, and exits 0; a second signal exits at once.

## Health

The worker listens only on its health port (`worker health port` setting). Compose does not publish that port. The compose health check runs `node src/ops/healthcheck.mjs worker`.

## Housekeeping

The host prunes only its own operational tables: the event outbox, processed-event records, idempotency keys, staff and customer sessions, inbound events, job ticks and cache invalidations. It never reads or deletes a plugin table, the audit log, identities or settings. Every store scope is covered.

| What                                                  | Default    | Setting                         |
| ----------------------------------------------------- | ---------- | ------------------------------- |
| Outbox rows with status done, processed-event records | 7 days     | `housekeeping outbox days`      |
| Idempotency rows, counted from completion             | 7 days     | `housekeeping idempotency days` |
| Sessions, counted from expiry, idle limit or revoke   | 30 days    | `housekeeping session days`     |
| Interval of `housekeeping.run`                        | 60 minutes | `housekeeping run minutes`      |

Pending and dead outbox rows are never pruned. The idempotency replay window stays 24 hours; the 7 days only decide when a finished row is deleted. The audit log has its own retention setting (`audit retention days`) and is not part of housekeeping. Plugins keep their own retention settings for their own tables, for example webhook delivery rows and notification outbox rows (30 days by default in those plugins).

### Prune Plugin Tables From the Event

Once per interval the host appends `housekeeping.run` for every active store (never the platform scope). With several processes on PostgreSQL only the process that wins the job tick sends it. The payload is `{ "at": "<ISO time>" }`.

A plugin that owns operational tables lists `housekeeping.run` under `events.subscribes`, subscribes in `activate()` with `events.on('housekeeping.run', '<handler>')`, and deletes only its own old rows. The handler must be idempotent, because delivery can repeat.

## Queue consumers

The worker provides the consumer registry and loop. The first real queue consumers ship with later core commerce plugins.
