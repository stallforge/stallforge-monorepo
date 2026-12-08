# Admin jobs, audit and health

The admin Jobs, Audit and Health pages read these HTTP routes. They are read-only: there is no "run now" for jobs in this release.

## Jobs

- `GET /api/jobs` needs `job:read`. It lists every declared job (attached plugins only), sorted by plugin then id.
- Each row carries `schedule`, `status`, `last`, `next_run_at`, `attempts` and `running`.
- Status words: `succeeded`, `failed`, `running`, `retrying`, `never_run`, `skipped`.
- `GET /api/jobs/:plugin/:id/runs` returns run history newest first. Query `limit` (default 50, max 100) and `before` (run id) page older rows; the answer includes `next_before` or null.

### Retry

A failed scheduled tick retries up to three more times (four attempts total). Delays are 30 seconds, then 2 minutes, then 8 minutes (base 30 s, factor 4, cap 15 minutes). If the next regular tick is due sooner than the retry delay, the regular tick wins and the retry is not armed. Skips (`gate_held`, `tick_taken`) are stored and not retried. Manual `runJob` calls do not retry.

### Storage

Every attempt is stored with plugin, job id, start and end time, status, attempt number, error code and a redacted message of at most 300 characters. Housekeeping keeps the newest 50 rows per job.

## Audit

- `GET /api/audit` needs `audit:read`. Newest first, 50 per page by default, 200 at most.
- Filters (AND): `actor_id`, `actor_type`, `action_prefix`, `target_prefix`, `outcome`, `from`, `to`.
- Cursors: `before` pages older entries; `after` pages newer. Answers include `next_before` and `prev_after` (entry ids).
- `GET /api/audit/:id` returns one entry or 404.
- Details are already redacted when written; the routes return that stored text.

## Health (doctor)

- `GET /api/system/doctor` needs `system:read`.
- The body mirrors the doctor command checks, grouped as `runtime`, `plugins`, `registry` and `deployment`.
- Statuses on the wire: `passed`, `warning`, `failed`, `not_checked`.
- One run at a time; results are cached for 10 seconds (`cached: true` on a cache hit). Pass `?fresh=true` to force a new run; concurrent callers still share the in-flight promise.
- Check detail strings never include configuration secrets.
