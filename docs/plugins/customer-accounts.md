---
title: Customer accounts plugin
section: Plugins
order: 61
---

# Customer Accounts Plugin

The built-in customer-accounts plugin owns credentials and account tokens. Identity, profile and addresses stay in the [customers](customers.md) plugin; order history stays in the [orders](orders.md) plugin. Both are reached through declared services.

## Publishable Account Routes

| Method | Path | Policy | Idempotency | Notes |
| --- | --- | --- | --- | --- |
| `POST` | `/customers/register` | publishable | optional | Always answers `202 { ok, email_verification_required }`. Never adopts an existing customers row. |
| `POST` | `/customers/sign-in` | publishable | none | Returns the host `set-cookie` header. Optional guest cart merge via `guest_cart_id` and `x-cart-token`. |
| `POST` | `/customers/request-password-reset` | publishable | — | Always answers `202 { ok: true }`. |
| `POST` | `/customers/reset-password` | publishable | — | Consumes a one-time reset token. |
| `POST` | `/customers/verify-email` | publishable | — | Consumes a one-time verification token. |

Registration does not open a session. The storefront signs in afterwards so guest-cart merge stays in one place.

## Customer Session Routes

Every route below uses policy `customer`. The customer id comes only from `request.actor.id`. Handlers never read a customer id from the body, query or path.

| Method | Path | Idempotency | Notes |
| --- | --- | --- | --- |
| `POST` | `/customers/sign-out` | — | Copies the host `clear_cookie` into `set-cookie`. |
| `GET` | `/customers/me` | — | Safe customer view plus `email_verified`. |
| `PATCH` | `/customers/me` | optional | Allow-listed profile fields only. Email changes are not supported here. |
| `GET`/`POST` | `/customers/me/addresses` | optional on write | Forwards to customers address services. |
| `PATCH`/`DELETE` | `/customers/me/addresses/:id` | optional | Cross-customer address ids answer `404`. |
| `GET` | `/customers/me/orders` | — | Forwards to `list_by_customer` with limit clamped 1–50. |
| `GET` | `/customers/me/orders/:id` | — | Forwards to `get_order_for_customer`. |
| `POST` | `/customers/me/claim-guest-orders` | optional | Requires a verified email even when sign-in verification is off. |
| `POST` | `/customers/request-email-verification` | — | Queues a verification link for the signed-in customer. |
| `POST` | `/customers/me/deletion-request` | required | Needs the current password. Emits `customer.deletion_requested` once. |
| `POST` | `/customers/me/export-data` | required | Returns one self-service data bundle for the actor only. |

## Cookie Model

The plugin calls `sessions.issue_customer` and `sessions.revoke_customer` only. The host builds the `HttpOnly` `SameSite=Lax` cookie string. Handlers copy `set_cookie` or `clear_cookie` into the answer header and never parse or edit cookie text.

## Passwords and Lockout

Passwords are hashed and verified only through `crypto.password_hash` and `crypto.password_verify` (Argon2id in the host). Ten failed sign-ins lock an account for 15 minutes by default (both are settings). A locked account, a wrong password and an unknown email share one `401` answer with reason `invalid_credentials`.

## Email Verification and Reset Links

| Setting | Default | Role |
| --- | --- | --- |
| `email_verification_enabled` | `false` | When true, sign-in refuses unverified customers |
| `storefront_base_url` | `""` | Required before any link mail is queued |
| `verify_link_path` | `/account/verify-email` | Storefront verification page |
| `reset_link_path` | `/account/reset-password` | Storefront reset page |
| `reset_ttl_minutes` | `15` | Reset link lifetime |
| `verify_ttl_hours` | `24` | Verification link lifetime |
| `max_failed_sign_ins` | `10` | Failures before lockout |
| `lockout_minutes` | `15` | Lockout duration |

Tokens are 256-bit random values. The database stores only the SHA-256 hash. The raw token leaves the plugin only inside `notification-templates.queue_notification` vars, named in `redactable_fields` with `redact_after` set 24 hours out. Event payloads and audit details never carry the token.

The storefront must serve the link pages at the configured paths. Claiming guest orders always needs a verified email, whatever the sign-in verification setting says.

## Guest Cart Merge

When sign-in includes `guest_cart_id`, the plugin calls cart `merge_cart` with the `x-cart-token` header value as `guest_cart_token`. A merge failure leaves sign-in at `200` with `cart_merge: "failed"` and still sets the session cookie.

## Deletion Request and Erasure

A signed-in customer starts erasure with `POST /customers/me/deletion-request` and their current password. A wrong password answers like any other wrong password and does not change the lockout counter. A successful request sets `deletion_requested_at`, audits with the customer id only, and emits `customer.deletion_requested` with `customer_id`, `requested_at`, and `email_hash` (SHA-256 of the lowercased, trimmed email). A repeated request returns the same pending answer and emits nothing more.

`email_hash` is guessable: anyone who can read the event can test a candidate email against it. It travels so other plugins can anonymize guest rows that match the email. This plugin holds no email of its own and ignores the hash during erasure.

The privacy plugin turns that event into `privacy.erasure_requested`. Every plugin that holds personal data anonymizes its own tables and emits `privacy.erasure_completed` with its own plugin name. This plugin deletes credentials, tokens and group memberships for that customer, revokes sessions, and reports completion on every delivery (including retries). It never walks another plugin's tables and never names another plugin in the erasure handler.

## Self-Service Export

`POST /customers/me/export-data` returns `{ generated_at, customer, addresses, orders, orders_truncated, groups, account }` for the actor only. Orders are read in pages of 50 up to 20 pages; `orders_truncated` is true when more remain. `account` holds `email_verified_at` and `password_changed_at` and never a password hash, token or token hash. The bundle covers only data reachable through declared services (customer profile and addresses, orders `list_by_customer`, and this plugin's own group memberships). Other plugins that hold personal data are not asked. The audit entry holds only the customer id.

## Keep Tax Context Current

Every membership change and every erasure pushes the customer's full group id list to the cart through `set_customer_groups`. A customer may belong to at most 50 groups; joining a 51st returns 409 with reason `group_limit`. Re-adding a group the customer already belongs to still succeeds and repeats the push, so a retry with the same idempotency key repairs an interrupted call.

## Customer Groups

Staff manage groups through permissioned routes. Policies are `customer-groups:read` and `customer-groups:write`. Price-table use of groups is not part of this plugin.

| Method | Path | Policy | Idempotency | Notes |
| --- | --- | --- | --- | --- |
| `GET` | `/groups` | `customer-groups:read` | — | Cursor pagination, limit 1–50 (default 20). |
| `POST` | `/groups` | `customer-groups:write` | required | Unique name (1–80 characters). |
| `GET` | `/groups/:id` | `customer-groups:read` | — | Includes a capped `member_count`. |
| `PATCH` | `/groups/:id` | `customer-groups:write` | required | Rename or change description. |
| `DELETE` | `/groups/:id` | `customer-groups:write` | required | Removes the group and every membership in batches. |
| `GET` | `/groups/:id/members` | `customer-groups:read` | — | Returns `{ items: [{ customer_id }], next_cursor }`. |
| `POST` | `/groups/:id/members` | `customer-groups:write` | required | Checks the customer exists; duplicate add is a no-op. |
| `DELETE` | `/groups/:id/members/:customer_id` | `customer-groups:write` | required | Idempotent remove. |

Staff routes take ids from the path or body on purpose. Customer session routes never do.

## Settings

This plugin adds no settings beyond the email verification, storefront link, reset/verify TTL and lockout settings listed above. Export, deletion and groups introduce no new settings.
