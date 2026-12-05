# Database setup

An administrator moves the instance from the built-in SQLite system store to PostgreSQL from one page (`/setup` while setup is open, `/admin/setup` afterwards).

## Flow

1. Create the first administrator with the one-time setup token.
2. Sign in.
3. Attach the bundled PostgreSQL plugin.
4. Enter owner and runtime connection URLs, choose pooled or direct, choose a TLS mode, optionally paste a CA.
5. **Test** runs reachability, version, TLS, role, pooler, extension and empty-target checks.
6. **Dry run** copies nothing lasting; the boot record stays on SQLite and the target stays empty.
7. **Migrate** copies data, flips the boot record, and moves the process to the commerce stage without a restart.

Progress is polled from `/api/setup/database/status`. Responses never echo a URL, host, user, password or CA text.

## TLS modes

| Mode                   | Meaning                                                                                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verify-full`          | Default. Full certificate verification against the system trust store.                                                                                            |
| `verify-ca-pinned`     | Selected automatically when a CA PEM is pasted; the fingerprint is shown in the summary.                                                                          |
| `encrypted-unverified` | Encrypted but not verified. Requires typing the exact acknowledgement sentence. Audited, warned on every boot (`x-instance-warnings` and `doctor`), never silent. |
| `plain-local`          | No TLS. Allowed only for loopback or a flagged single-label service name.                                                                                         |

TLS settings must not appear inside the URL (`sslmode` and related query keys are refused).

## Boot and recovery

- A wiped volume that still points at a populated database (via `DATABASE_CONNECTION_PATH`) refuses to start with exit code 2.
- An interrupted cutover is recovered before serving.
- A database whose generation is older than the boot record is refused (exit 2).
- When the active PostgreSQL database is unreachable, the process starts in degraded mode: only `/health/live`, `/health/ready` (503), `/api/setup/database/status` and `POST /setup/recover` answer. A recovery token is printed once; only its hash is stored. Commerce data is never written to the retired SQLite file.

## Frozen SQLite schema

After cutover the SQLite file is retired. Only the boot tables may still be written. Later schema changes for those boot tables need a dedicated path; core commerce migrations apply on PostgreSQL.
