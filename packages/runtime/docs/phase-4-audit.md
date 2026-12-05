# Runtime hardening audit

Read-only review of areas not covered by the cutover, retired-store, outbox and scope hardening work. Verdicts are CONFIRMED DEFECT, NOT A DEFECT, or NOT CONFIRMED. Fixes in this change are limited to confirmed defects that needed no design work.

## queue

Files read: `src/providers/queue.mjs` 1-132, `src/worker/consumers.mjs` 1-128

| Question                                        | Verdict                                | Evidence                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| scope predicate on every query                  | NOT A DEFECT for enqueue/reserve/depth | `queue.mjs:35-40`, `:78-80`, `:117-125` filter `tenant_id` and `store_id`. Acknowledge runs inside `runScoped` (`:104`) so PostgreSQL RLS still applies; the DELETE itself only matches `id` and lease (`:105-108`).                                                                      |
| lease owner checked on ack/nack/extend          | CONFIRMED DEFECT (needs a decision)    | There is no `reserved_by` (or equivalent) column and no nack/extend API. `acknowledge` only checks `reserved_until > now` (`:105-108`). Consumers leave the lease on handler failure (`consumers.mjs:60-61`) instead of nacking. Adding ownership needs a schema change — not fixed here. |
| expired lease acked by old owner                | NOT A DEFECT                           | Ack requires `reserved_until > ?` (`:106`), so an expired lease cannot be acked.                                                                                                                                                                                                          |
| attempt counting separate from delivery success | NOT A DEFECT                           | Attempts increment on reserve (`:85`), success deletes the row on acknowledge.                                                                                                                                                                                                            |
| dead items kept or lost                         | NOT A DEFECT                           | Past `maxAttempts` the consumer acknowledges (deletes) the row (`consumers.mjs:46-48`). Failed attempts below the limit stay until the lease expires and are redelivered.                                                                                                                 |

## lock

Files read: `src/providers/lock.mjs` 1-69

| Question                                   | Verdict                                                                                  | Evidence                                                                                                                                                                                                                          |
| ------------------------------------------ | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| advisory lock released on every error path | NOT A DEFECT                                                                             | `pg_advisory_xact_lock` is transaction-scoped (`:11-14`, `:17-18` in job-ticks). Commit or rollback releases it; there is no session unlock to fail.                                                                              |
| session vs transaction lock; pooler safety | NOT A DEFECT                                                                             | Transaction-level only. Safe behind a transaction pooler because the lock does not outlive the transaction.                                                                                                                       |
| lock key includes scope                    | NOT A DEFECT for advisory job ticks; CONFIRMED DEFECT (needs a decision) for lease locks | Job ticks hash `jobtick:${job}:${tick}` (`job-ticks.mjs:18-19`). Lease rows in `lock_leases` have no tenant/store columns (`lock.mjs:36-47`) — names are process-global. Scoping leases needs a schema decision — not fixed here. |
| process dies while holding                 | NOT A DEFECT                                                                             | Lease expiry via `expires_at` (`:36`); advisory locks die with the transaction/backend.                                                                                                                                           |

## cache

Files read: `src/providers/cache-shared.mjs` 1-86, `src/cache/memory-cache.mjs` 1-80

| Question                                                 | Verdict                  | Evidence                                                                                                                                                                                                                   |
| -------------------------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| every key includes tenant and store                      | NOT CONFIRMED            | The shared cache does not force scope into keys (`cache-shared.mjs:56-57`). Callers must include scope; nothing here proves they always do.                                                                                |
| invalidation polling advances cursor only after applying | CONFIRMED DEFECT → fixed | Was: `seen`/`cursor` updated before `cache.delete` (`cache-shared.mjs` prior order). A thrown delete left the id marked seen so the next poll skipped it. Now apply first, then record. Test: `test/audit/cache.test.mjs`. |
| failed poll can skip entries                             | CONFIRMED DEFECT → fixed | Same as above.                                                                                                                                                                                                             |
| unbounded map                                            | NOT A DEFECT             | `seen` is pruned against `cursor - overlapMs` (`:47`); memory cache is byte-bounded (`memory-cache.mjs:13-18`, `:63-66`).                                                                                                  |

## job tick

Files read: `src/providers/job-ticks.mjs` 1-44, `src/kernel/background.mjs` 1-112, `src/kernel/services.mjs` (tickLock wiring)

| Question                                                | Verdict                             | Evidence                                                                                                                                                                                  |
| ------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| two processes run one scheduled job in the same tick    | NOT A DEFECT                        | Claim takes an advisory xact lock then inserts `job_ticks` (`job-ticks.mjs:16-28`). Concurrent claimants serialize; duplicate insert returns false.                                       |
| next-run written before or after the run; crash between | NOT A DEFECT (documented behaviour) | The tick row is inserted before the handler runs. A crash after claim skips that tick permanently.                                                                                        |
| throwing job stops the tick for other jobs              | NOT A DEFECT                        | Background housekeeping catches per-name errors (`background.mjs:58-63`); relay failures are caught (`:54-57`). Consumer handler failures are caught per message (`consumers.mjs:53-61`). |

## idempotency

Files read: `src/idempotency/store.mjs` 1-99

| Question                                     | Verdict       | Evidence                                                                                                                                      |
| -------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| key unique per scope and operation           | NOT A DEFECT  | Identity is tenant, store, caller, `method route`, key (`:10`, `:56`).                                                                        |
| same key different hash returns conflict     | NOT A DEFECT  | `kind: 'reuse'` → `idempotency_key_reuse` (`:41`, `:66-67`).                                                                                  |
| in-progress recoverable after crash; expires | NOT A DEFECT  | Stale in-flight rows older than `STALE_MS` are deleted and reclaimed (`:39-45`); completed rows expire via `expires_at` (`:39`, purge `:90`). |
| stored response bounded                      | NOT CONFIRMED | Headers are filtered (`:9`, `:15-17`) but body/text size is not capped in this module.                                                        |

## numbers

Files read: `src/numbers/series.mjs` 1-142

| Question                                | Verdict      | Evidence                                                                                            |
| --------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------- |
| allocation gap-free under rollback      | NOT A DEFECT | `allocate` mutates only through the caller’s transaction (`:71-102`); comment at file top.          |
| row locked or atomically incremented    | NOT A DEFECT | Dummy `UPDATE ... SET next_value = next_value` takes the row lock (`:76`), then increments (`:97`). |
| series scoped including tenant-wide `-` | NOT A DEFECT | Lookup prefers store then `TENANT_WIDE_STORE` (`:24-29`).                                           |

## rate limit

Files read: `src/http/public-limit.mjs` 1-67, `src/auth/rate-limit.mjs` 1-37

| Question                             | Verdict      | Evidence                                                                                                                               |
| ------------------------------------ | ------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| key includes scope and actor/address | NOT A DEFECT | Public limiter uses `tenant:store:ip[:route]` (`public-limit.mjs:37-39`). Auth limiter is keyed by caller-supplied strings (IP, etc.). |
| window arithmetic safe at boundary   | NOT A DEFECT | Token refill uses elapsed ms (`public-limit.mjs:23`); sliding window filters stamps (`rate-limit.mjs:9`).                              |
| memory grow without bound            | NOT A DEFECT | `maxKeys` with LRU eviction (`public-limit.mjs:9`, `:20`; `rate-limit.mjs:3`, `:31`).                                                  |
| fail open or closed on store errors  | NOT A DEFECT | Both limiters are in-process maps; they do not call the store. Refusal is fail-closed when the bucket is empty.                        |

## worker

Files read: `src/worker/worker.mjs` 1-128, `src/worker/consumers.mjs` 1-128, `src/kernel/background.mjs` 1-112, `src/worker/health.mjs` (live/ready only)

| Question                                           | Verdict       | Evidence                                                                                                                                                                              |
| -------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| after reload, old timers/pollers/consumers stopped | NOT A DEFECT  | `stop()` clears the epoch timer, closes health, and `kernel.shutdown` (`worker.mjs:78-91`); background `stop` clears timers and stops relay/cache/consumers (`background.mjs:86-95`). |
| exit code on SIGTERM and refusal                   | NOT CONFIRMED | Worker refusal throws on unreachable DB (`worker.mjs:25-28`); process-level SIGTERM wiring lives outside these files and was not traced end-to-end here.                              |
| health route exposes only status                   | NOT A DEFECT  | Worker health registers `/health/live` and `/health/ready` only (`health.mjs`).                                                                                                       |

## physical names

Files read: `packages/contracts/src/data-api/physical-name.mjs` 1-12 (read-only), `src/loader/tables.mjs` 17-20, 145-152, `src/data/sqlite-backend.mjs` 100-108

| Question                                                           | Verdict                             | Evidence                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------ | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| reject/strip quote, NUL, whitespace, uppercase; 63-byte uniqueness | NOT A DEFECT at the loader boundary | Table/column names must match `^[a-z][a-z0-9_]{0,60}$` (`tables.mjs:17`, `assertIdentifiers`). `physicalTableName` hashes overlong names instead of truncating two inputs to one (`physical-name.mjs:7-11`). The contracts helper itself does not validate characters; callers that skip the loader are outside this path. |
| every use quoted with the same helper                              | NOT CONFIRMED                       | SQLite backend embeds the physical name after an allow-list check (`sqlite-backend.mjs:107-108`). Postgres uses `physicalTableName` for declare (`postgres-backend.mjs:53`). Not every SQL string site was exhaustively listed.                                                                                            |

## Not confirmed and not read

- Full SDK scan profile and plugin sandbox paths.
- Every call site that builds a cache key for tenant/store inclusion.
- Process entrypoint SIGTERM → worker shutdown exit-code mapping.
- Queue behaviour under SQLite without RLS for cross-tenant ack by guessed id (needs an explicit attack test).
- Idempotency stored body size cap.
- Rate-limit behaviour when a custom store-backed limiter is added later (none exists today).

## Needs a decision

1. Queue lease ownership: add `reserved_by` (or equivalent) and check it on acknowledge; optionally add nack/extend.
2. Lease locks: add `tenant_id` / `store_id` on `lock_leases` (names are process-global today).
