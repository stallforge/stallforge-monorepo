# First run

All settings use the `<PREFIX>_` environment variables described in [configuration.md](configuration.md). There is no default administrator password and no default master key.

## Start

From the runtime package:

```sh
npm start
# or: node src/main.mjs serve
```

On a fresh data folder the process opens in setup mode. After it listens, it prints one JSON log line with `msg` equal to `setup_required`. That line includes `setup_url` (the public base URL plus `/setup`, or `http://localhost:<port>/setup` when no public URL is set) and `setup_token`. The plain token is shown once in that line. Only a hash of the token is stored. Every start while no administrator exists replaces the token; after an administrator exists, later starts print no token and remove any leftover token row.

## Create the administrator

Ask how to finish setup:

```sh
curl -sS "http://localhost:<port>/setup"
```

Create the first administrator with the one-time token from the log:

```sh
curl -sS -X POST "http://localhost:<port>/api/setup/admin" \
  -H 'content-type: application/json' \
  -d '{"token":"<token>","email":"admin@example.test","password":"<password>","display_name":"Admin"}'
```

A successful response is status 201 with the new identity `id`, `email`, `display_name`, and `next` set to `/api/auth/sign-in`. After that, `/setup` and `/api/setup/admin` answer 404 permanently, including after a restart.

## Headless install

Set both administrator variables before the first start (or the `_FILE` form for the password):

- `<PREFIX>_ADMIN_EMAIL`
- `<PREFIX>_ADMIN_PASSWORD` or `<PREFIX>_ADMIN_PASSWORD_FILE`

They are read once while no administrator exists. If both are set, the process creates the administrator during start and does not print a setup token. If only one is set, or the password fails the password rules, start stops with exit code 2. After an administrator exists, later starts ignore the variables and log one warning. Remove them from the environment after the first successful install. The password value stays in the process environment until that process ends; this build does not scrub it after read.

## Master key

Supply a key with `<PREFIX>_MASTER_KEY` or `<PREFIX>_MASTER_KEY_FILE`. The value is `<key_id>:<base64 of 32 bytes>`. On a first install with an empty data folder and no key setting, the process writes `master.key` under the data directory with owner-only mode (`0600`) and never overwrites an existing file. There is no built-in default key. If encrypted rows exist and no usable key is available, boot stops with exit code 2.

## Routes before the administrator exists

While the stage is setup, only these paths answer:

- `GET /setup`
- `POST /api/setup/admin`
- `POST /api/auth/sign-in`
- `POST /api/auth/sign-out`
- `GET /health/live`
- `GET /health/ready`

Other core routes, including metrics and session management, answer 404 until the stage becomes system.

## Exit codes and shutdown

| Code | Meaning                                                                                                          |
| ---- | ---------------------------------------------------------------------------------------------------------------- |
| 0    | Normal stop after a clean shutdown                                                                               |
| 1    | Failure (runtime error, failed shutdown, second signal, uncaught exception)                                      |
| 2    | Configuration or key problem (invalid settings, incomplete headless administrator, encrypted data without a key) |

The first `SIGTERM` or `SIGINT` starts a graceful shutdown (drain, flush buffers, stop plugins, close the store) and then exits 0 when that succeeds. A second signal exits 1 at once.
