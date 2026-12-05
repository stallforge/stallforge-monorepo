# Vendor probe

Use this command to check a managed PostgreSQL vendor before you migrate a real store.

## What to create at the vendor

1. An empty scratch database (no tables).
2. An owner role that can create tables and extensions.
3. A runtime role that is not a superuser and does not bypass row-level security.

## Env file

Keep the file **outside every git repository**. Example variables:

```
PROBE_LABEL=
PROBE_OWNER_URL=
PROBE_RUNTIME_URL=
PROBE_POOLED_URL=
PROBE_TLS_MODE=verify-full
PROBE_CA_FILE=
PROBE_ACKNOWLEDGEMENT=
```

`PROBE_TLS_MODE` defaults to `verify-full`. For a pinned CA, set `PROBE_CA_FILE` to a PEM file. For `encrypted-unverified`, set the acknowledgement to the exact sentence required by the setup page.

## Command

From the runtime folder:

```
node tools/vendor-probe.mjs --env-file /path/outside/repos/probe.env
```

Optional: `--bundle /path/to/database-postgres/index.mjs` and `--json`.

## Reading the report

Each step prints `ok`, `fail` or `skip` with a short message:

- `connect` — plugin ping
- `tls` — mode, encrypted/verified, error code and choices when verification fails
- `roles` — runtime and owner role facts
- `pooler` — declared vs detected; pooled lock when a pooled URL is set
- `extensions` — required extensions
- `suite` — data-contract subset (insert/get/update/delete/list/adjust/batch)
- `cutover_dry_run` — real cutover engine with `dryRun: true` on temp SQLite data

The last line is `result: PASS` or `result: FAIL`. Exit codes: `0` pass, `1` a check failed, `2` not run (missing variables or env file inside a git tree).

Hosts, users, passwords and CA text never appear in the report.
