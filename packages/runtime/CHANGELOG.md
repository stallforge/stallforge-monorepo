# Changelog

## Unreleased

### Added

- Supervised child-process runner for unreviewed plugins (permission model, JSON IPC, host-checked SDK and network, heartbeats, capped respawn, in-place upgrade). See `docs/trust-and-containment.md`.
- Write gate, maintenance mode, and hot plugin activation behind a stable fetch handler; Ajv compile cache across layer rebuilds; `GATE_DRAIN_MS` and `ACTIVATION` settings; bundle hash / load-key audit and application-builder boundary check. See `docs/hot-activation.md`.
- Provider store over the database slot, retargetable active store, shared store contract suite, PostgreSQL transaction-lock migration runner (`pg-xact`), `postgres` migration namespace, and image pin check (`image-plugins.json` + `tools/pin-image-plugins.mjs`) for official image database plugins.
- Container image and compose file (pinned Node 26 slim, non-root, read-only root, health check); `doctor`, `migrate`, `worker` (reserved), and `env-example` commands; host-conformance suite on the testkit and the real kernel; settings-table gate for unreviewed plugins (`plugins.allow_unreviewed`) with `GET`/`PUT /api/plugins/unreviewed-setting`.
- Kernel guard with circuit breaker, loop sampler and timer leak watch; plugin approval and reactivation (routes and `plugin approve` command); feature registry; trust and containment document; extended boundary checks for core and core plugins.
- Host areas for the nineteen SDK methods, SQLite plugin data backend with conformance cases, inbound webhooks with raw bodies, and the kernel loader adapter as the default `createLoader`.
- Setup mode with a one-time token, atomic first administrator (HTTP and headless), and stage record (migration 0050).
- Kernel assembly: boot checks, setup-stage route restriction, plugin loader seam, `createKernel`, graceful signal handling, and `node src/main.mjs serve` / `npm start`.
- First-run operator document.

### Migration notes

- The `ALLOW_UNREVIEWED_PLUGINS` environment variable is removed. Remove it from the environment before upgrading; a stale value stops the start. Turn unreviewed plugins on through `PUT /api/plugins/unreviewed-setting` when they are wanted (needs Node 25 or later).
- Migration `0050_setup.sql` adds `setup_token` and `instance_stage`. Forward-only; roll back by restoring a prior data directory.

- System store on the SQLite module of Node, forward-only migration runner with checksums and a lock, and the boot record.
- Password hashing, token hashing and signing, the master keyring and secret vault, secret import from the environment, the audit writer, and a settings repository.
- HTTP route layer with declared policy, strict validation, health/ready/metrics, route-policy and boundary checks.
- Identity and sign-in: identities with separate credentials, Argon2id with scrypt verify and rehash, lockout and per-IP limits, hashed sessions, host cookie and bearer mode, notification outbox, one-time reset and verification links, and sign-in routes.
- Access control: roles with resource:operation policies, four actor types with scoped assignments, hashed API keys, deny-by-default authorizer, last-superuser guard, bounded permission cache, and a low-value write buffer.
- Plugin loader: configured list at boot, bundle hash and scan, dependency order, dormancy, approval, exclusive slots, settings, derived tables, policies, routes, live instances and lifecycle.

## 0.1.0

- Repository scaffold with configuration loader, JSON logger, Node policy and CI guards.
