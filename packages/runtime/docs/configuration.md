# Configuration

All configuration comes from environment variables or mounted files; nothing needs editing inside the image. Every variable starts with `<PREFIX>_`, the upper-case product slug (hyphens become underscores). Every value is checked at startup, all problems are reported at once, and the process exits with code 2 (0 normal, 1 failure).

A secret also accepts a `_FILE` twin (for example `<PREFIX>_MASTER_KEY_FILE`) naming a mounted file; set one, never both. A variable that starts with the prefix but is not listed here stops the start. Plugin secrets use `<PREFIX>_SECRET_<PLUGIN>_<KEY>` and the same `_FILE` twin.

| Variable                            | Default                   | Meaning                                                                                                                                                   |
| ----------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<PREFIX>_DATA_DIR`                 | `./data` (image: `/data`) | System store, plugin bundles, uploads, master key file.                                                                                                   |
| `<PREFIX>_HOST`                     | `127.0.0.1`               | Listen address.                                                                                                                                           |
| `<PREFIX>_PORT`                     | `3000`                    | Listen port, 1 to 65535.                                                                                                                                  |
| `<PREFIX>_PUBLIC_URL`               | none                      | Public base URL; cookies need https or localhost.                                                                                                         |
| `<PREFIX>_LOG_LEVEL`                | `info`                    | debug, info, warn or error.                                                                                                                               |
| `<PREFIX>_MASTER_KEY`               | none (secret)             | Key id, a colon and 32 bytes in base64.                                                                                                                   |
| `<PREFIX>_MASTER_KEY_PREVIOUS`      | none (secret)             | Older master keys, one per line or comma separated.                                                                                                       |
| `<PREFIX>_SIGNING_KEY`              | none (secret)             | At least 32 bytes in base64, never a master key.                                                                                                          |
| `<PREFIX>_ADMIN_EMAIL`              | none                      | Headless install: first superadmin, read once.                                                                                                            |
| `<PREFIX>_ADMIN_PASSWORD`           | none (secret)             | Headless install: its password, read once.                                                                                                                |
| `<PREFIX>_METRICS_TOKEN`            | none (secret)             | Bearer token for the metrics endpoint.                                                                                                                    |
| `<PREFIX>_PLUGIN_TIMEOUT_MS`        | `5000`                    | Guard timeout, 100 to 60000.                                                                                                                              |
| `<PREFIX>_PLUGIN_BLOCK_LIMIT_MS`    | `250`                     | Longest synchronous plugin part, 10 to 5000.                                                                                                              |
| `<PREFIX>_SESSION_ABSOLUTE_DAYS`    | `14`                      | Absolute session life, 1 to 90.                                                                                                                           |
| `<PREFIX>_SESSION_IDLE_HOURS`       | `24`                      | Idle session life, 1 to 720.                                                                                                                              |
| `<PREFIX>_AUDIT_RETENTION_DAYS`     | `365`                     | Audit retention, 0 keeps everything.                                                                                                                      |
| `<PREFIX>_DRAIN_MS`                 | `25000`                   | Shutdown drain time, 1000 to 120000.                                                                                                                      |
| `<PREFIX>_GATE_DRAIN_MS`            | `10000`                   | Write-gate drain time for swaps and maintenance, 500 to 120000.                                                                                           |
| `<PREFIX>_ACTIVATION`               | `swap`                    | Plugin activation mode: `swap` rebuilds the running application; `restart` only edits the plugin list and answers that a restart is required.             |
| `<PREFIX>_ALLOW_UNREVIEWED_PLUGINS` | `false`                   | Reserved: unreviewed plugins need a process transport this version does not have; setting it to true makes `doctor` fail and changes nothing at run time. |

See also [first-run.md](first-run.md) for the first start, setup token and headless administrator, [host-areas.md](host-areas.md) for the SDK methods plugins call through the host, and [trust-and-containment.md](trust-and-containment.md) for plugin trust, the in-process guard and approval.
