# Admin users and roles

Staff, roles and the policy catalog are managed through the admin API after setup. Every mutating call needs an idempotency key. Deny-by-default still applies: a caller needs the named permission on each route.

## Policy catalog

`GET /api/policies` (`role:read`) returns the registered policies grouped by owner, then resource, then operation. Use it when building a role form so the admin only picks policies the runtime knows.

## Roles

| Method | Path             | Permission   |
| ------ | ---------------- | ------------ |
| GET    | `/api/roles`     | `role:read`  |
| GET    | `/api/roles/:id` | `role:read`  |
| POST   | `/api/roles`     | `role:write` |
| PUT    | `/api/roles/:id` | `role:write` |
| DELETE | `/api/roles/:id` | `role:write` |

Create and update bodies take `name`, optional `description`, and `policies` (strings from the catalog). The system superuser role cannot be edited or deleted. A role that still has assignments cannot be deleted until those assignments are revoked.

## Users

| Method | Path                                       | Permission         |
| ------ | ------------------------------------------ | ------------------ |
| GET    | `/api/users`                               | `actor:read`       |
| GET    | `/api/users/:id`                           | `actor:read`       |
| POST   | `/api/users`                               | `actor:write`      |
| PUT    | `/api/users/:id`                           | `actor:write`      |
| DELETE | `/api/users/:id`                           | `actor:write`      |
| POST   | `/api/users/:id/assignments`               | `assignment:write` |
| DELETE | `/api/users/:id/assignments/:assignmentId` | `assignment:write` |

List accepts optional `type` (`staff`, `team`, `api-key`, `partner`), `limit` and `after` (cursor). Each user view includes email (staff only), status, role assignments (role id and name, scope, narrowing), `last_sign_in_at` and the count of active sessions.

`POST /api/users` creates a staff identity and matching actor, assigns the listed roles at platform scope, and returns a one-time password in `one_time_password`. Show that password once to the operator. The audit log, application logs and the stored idempotency response never keep the clear value. A replay of the same idempotency key returns the user without the password and sets `one_time_password_shown` to true.

Disabling a staff user bumps the auth epoch and ends their sessions. Removing a user disables the identity, removes the actor and assignments, and ends sessions. A caller cannot remove their own account. The last active superuser cannot be disabled, removed or demoted.

## Platform-only policies

Some policies only make sense at platform scope (for example anything that can change tenancy or the whole install). Assigning a role that includes a platform-only policy to a tenant or store scope is refused. Updating a role so it gains a platform-only policy while non-platform assignments already exist is also refused. Platform scope assignments stay allowed.

## MFA reset

Resetting multi-factor authentication for a staff user is a command-line operations task. Follow the security and trust docs for that flow; the admin users API does not expose MFA reset.

## See also

- [admin-screens.md](admin-screens.md) — editable JSON screens, publish and plugin-shipped trees
