# Changelog

## Unreleased

### Added

- System store on the SQLite module of Node, forward-only migration runner with checksums and a lock, and the boot record.
- Password hashing, token hashing and signing, the master keyring and secret vault, secret import from the environment, the audit writer, and a settings repository.
- HTTP route layer with declared policy, strict validation, health/ready/metrics, route-policy and boundary checks.
- Identity and sign-in: identities with separate credentials, Argon2id with scrypt verify and rehash, lockout and per-IP limits, hashed sessions, host cookie and bearer mode, notification outbox, one-time reset and verification links, and sign-in routes.
- Access control: roles with resource:operation policies, four actor types with scoped assignments, hashed API keys, deny-by-default authorizer, last-superuser guard, bounded permission cache, and a low-value write buffer.
- Plugin loader: configured list at boot, bundle hash and scan, dependency order, dormancy, approval, exclusive slots, settings, derived tables, policies, routes, live instances and lifecycle.

## 0.1.0

- Repository scaffold with configuration loader, JSON logger, Node policy and CI guards.
