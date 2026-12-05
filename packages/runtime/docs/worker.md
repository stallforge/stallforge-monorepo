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

## Queue consumers

The worker provides the consumer registry and loop. The first real queue consumers ship with later core commerce plugins.
