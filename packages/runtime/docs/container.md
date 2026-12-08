# Running in a container

The image holds the runtime and nothing else: the data folder is the volume `/data`, settings come from environment variables or
mounted files, and logs are one JSON object per line on standard output. Every variable shares one prefix, the upper-case product
slug followed by an underscore; `<PREFIX>_NAME` below stands for it. Run `docker compose run --rm app env-example` to print every
setting with its default (secrets are named, never valued).

## Quickstart

1. Build the image once (no registry image exists yet): `npm run image:build`. It tags `runtime:local`.
2. Start it: `docker compose up`.
3. Read the log line with `"msg":"setup_required"`. It holds `setup_token` and `setup_url`. The token is printed once per start while no administrator exists.
4. Create the administrator with `POST /api/setup/admin` (token, email, password, display_name). Afterwards the setup route answers 404 and later starts print no token.

The service listens on `127.0.0.1:8080` only. Set `RUNTIME_PORT` to change the published port and `<PREFIX>_PUBLIC_URL` so the printed URL matches. Sessions use cookies only for an https or localhost public URL; otherwise sign-in answers with a bearer token (`doctor` warns).

## Roles and commands

The same image serves every role by command: `serve` (default: the API and its background jobs), `worker` (relay, jobs, consumers and housekeeping when the jobs setting is `worker`), `doctor`, `migrate` (core migrations), `plugin approve <name> --capabilities <list>`, `env-example`. Start the worker with `docker compose --profile worker up`. Example: `docker compose exec app node src/container.mjs doctor`. See `docs/worker.md`.

## What the container does

- Runs as the unprivileged `node` user on a read-only root filesystem, with `/tmp` as memory and all capabilities dropped.
- Writes only to `/data` (the system database, plugin folders, uploads and, on a first start without a key, the master key file). Back up the volume; the platform owns volumes and backups.
- On SIGTERM it stops accepting requests, drains in-flight ones, flushes audit and cache buffers, disposes plugins and closes the database, then exits 0. `stop_grace_period` is 30 seconds; a second signal exits at once.
- The image health check calls `/health/live`. A health check only marks the container unhealthy: plain compose does not restart an unhealthy container, so a plugin that blocks the event loop forever shows as unhealthy until the operator or the platform restarts it. The image runs Node 26, so the child-process path for unreviewed plugins is available when the instance setting allows them.

## Image plugin allow-list

Official plugins that ship inside the image are listed in `image-plugins.json` at the runtime root (`{ "format": 1, "plugins": [{ "name", "sha256" }] }`). The image build runs `node tools/pin-image-plugins.mjs --plugins <image-plugins-folder> --out image-plugins.json` after copying verified bundles into that folder. At boot the loader refuses an image-sourced official database plugin whose bundle hash does not match the pin. When the file is absent the check is off and boot logs `image_pins_absent` once.

## Limits

Plugins run in the server process; the scan and the guard are a guardrail, not a sandbox. The child-process path for unreviewed plugins needs Node 25 or later; the image ships Node 26, and `doctor` reports whether the path is available.
