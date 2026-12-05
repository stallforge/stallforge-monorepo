# PostgreSQL test speed

Baseline and later measurements for `npm run test:pg` and `npm run test:pg:worker`.
Settings that turn off durability on the test server are **test-only** and must never apply to production compose services.

## Machine

- Date: 2026-12-05 (monorepo)
- Node: v26.13.0
- PostgreSQL: 18.7 via Docker `sft-pg18-mono` on `127.0.0.1:55432`
- Method: `node tools/pg-timing.mjs --concurrency 4 --skip test/conformance-pg.test.mjs` then `--worker`

## Before

Monorepo Before was not measured before this change (template/wait helpers were already partially present). Recorded polyrepo prior full suite for context: `npm run test:pg` wall **1 927 805 ms** (~32.1 minutes), **167** tests; `test/conformance-pg.test.mjs` about **1 658 851 ms** (~27.6 minutes). That file is owned by the next speed plan and is skipped here.

## Groups

| group    | count | reason                                                      |
| -------- | ----: | ----------------------------------------------------------- |
| parallel |    37 | no shared-env or cluster-wide markers                       |
| serial   |     2 | `provider-contract` mutates PG_* env; conformance dominates |
| worker   |     9 | real processes and ports                                    |

## Test-only Postgres settings

Used by the `postgres-test` compose profile and by CI Postgres / Postgres-worker jobs. **Never for production.**

| setting            | value | why safe for tests                                        |
| ------------------ | ----- | --------------------------------------------------------- |
| fsync              | off   | scratch databases are thrown away                         |
| synchronous_commit | off   | same                                                      |
| full_page_writes   | off   | same                                                      |
| max_connections    | 300   | parallel files need headroom                              |
| shared_buffers     | 256MB | keeps the small test working set in memory                |
| data directory     | tmpfs | test service only; production `postgres` volume untouched |

## After (monorepo measured 2026-12-05)

| metric                                                            | value                                                         |
| ----------------------------------------------------------------- | ------------------------------------------------------------- |
| Main wall (parallel@4 + provider-contract@1, conformance skipped) | **148 207 ms**                                                |
| Worker wall (concurrency 1)                                       | **160 888 ms**                                                |
| Measured tests (main+worker, no conformance)                      | **172**                                                       |
| Databases created / cloned (main run)                             | 94 / 36                                                       |
| Full `npm run test:pg` including conformance                      | NOT RUN for After (still dominated by conformance; next plan) |
| CI `SHOW fsync` / `max_connections` proof                         | NOT RUN locally                                               |

Files still above 60 s: `test/cutover/lag.test.mjs` (~106 s).

## Acceptance

`npm run test:pg` wall at most 10 minutes (goal 5), every measured file under its budget, test count equal or higher than Before. Full suite 10-minute bar remains blocked on conformance speed work.
