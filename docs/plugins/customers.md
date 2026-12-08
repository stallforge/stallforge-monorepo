---
title: Customers plugin
section: Plugins
order: 60
---

# Customers Plugin

The built-in customers plugin stores staff-managed customer records and structured addresses. Guest checkout needs no customer row because address validation and email matching work without one.

## Manage Customer Records

| Field | Notes |
| --- | --- |
| `email` | Required trimmed lowercase string, unique per store, 3 to 254 characters with one `@` |
| `first_name`, `last_name`, `phone` | Optional plain text |
| `status` | Defaults to `active` |

Staff routes (`customers:write` and `customers:read`) provide `POST|GET /customers` and `GET|PUT|DELETE /customers/:id`. Duplicate emails fail with `conflict`.

## Validate and Store Addresses

Addresses belong to a customer and store a `formatted` snapshot built at write time:

| Field | Notes |
| --- | --- |
| `first_name`, `last_name`, `line1`, `city`, `postal_code`, `country` | Required |
| `company`, `line2`, `region`, `phone` | Optional |
| `country` | ISO 3166-1 alpha-2 code checked against the bundled country list |
| `region` | ISO 3166-2 form `CC-` plus 1 to 3 letters or digits whose `CC` prefix matches `country` |
| `formatted` | Snapshot combining name, company, street lines, locality, and country name |

Staff routes provide `POST|GET /customers/:id/addresses` and `PUT|DELETE /customers/:id/addresses/:addressId`. Deleting a customer deletes all associated addresses in one batch.

## Support Guest Checkout Without Accounts

`POST /addresses/validate` and the `validate_address` and `match_email` services validate addresses or compare emails without creating customer rows, letting guest checkout place orders without creating accounts.

## Built-In Address Validation Scope

Because the slot registry has no address-validation slot, validation lives inside this plugin. It checks `country` against the bundled ISO 3166-1 list and validates `region` only against the `CC-XXX` syntactic form rather than a full subdivision table.

## Customer Actor and Session Token

A customer is a distinct actor type separate from staff, team, API key, and partner actors. The runtime uses opaque `sfc_<id>.<secret>` bearer tokens with 32 random base64url bytes, storing only the SHA-256 hash and returning `{ type: "customer", id }` or `null` from verification. Sign-in routes and screens are not built yet, so this model is verified only at the token, cookie helper (see [Session Cookie Helper](../api.md#session-cookie-helper)), and authorization layers. Because customer actors hold no role assignments, permission-gated routes deny them while `authenticated` routes accept signed-in customers.

## Use Customer Services From Other Plugins

Other plugins cannot read `customers` tables directly; they reach customer and address state only through declared services via `sdk.plugins.call`. A caller must list `customers` with range `^0.2.0` in `dependencies` and declare `plugins:call` in `capabilities`. None of the service handlers is bound to an HTTP route.

Every customer read or write returns only the safe customer view (`id`, `email`, `first_name`, `last_name`, `phone`, `status`, `email_verified_at`, `marketing_opt_in`) or address view (`id`, `customer_id`, address fields, `formatted`, `is_default`) rather than raw storage rows.

| Service | Input | Output | Behavior |
| --- | --- | --- | --- |
| `create_customer` | `{ email, first_name?, last_name?, phone?, marketing_opt_in? }` | `{ customer }` | Lowercases email, defaults `status` to `active`, rejects duplicates with `conflict` |
| `get_customer` | `{ customer_id }` | `{ customer }` | Returns the safe view or throws `not_found` for missing or anonymized rows |
| `find_by_email` | `{ email }` | `{ customer: view \| null }` | Matches case-insensitively; returns `null` for unknown, malformed, or anonymized rows |
| `update_customer` | `{ customer_id, patch }` | `{ customer }` | Updates `email`, `first_name`, `last_name`, `phone`, `marketing_opt_in`, or `email_verified_at`; clears `email_verified_at` when email changes unless `patch` sets it; rejects `status` |
| `list_addresses` | `{ customer_id }` | `{ items }` | Returns customer addresses sorted with `is_default: true` first |
| `save_address` | `{ customer_id, address_id?, address, is_default? }` | `{ address }` | Validates through `validateAddress`; caps each customer at 50 addresses (`conflict` with reason `address_limit`); checks address ownership on updates; clears other defaults atomically when `is_default` is `true` |
| `delete_address` | `{ customer_id, address_id }` | `{ deleted: true }` | Verifies ownership by `customer_id` before deleting |
| `anonymize_customer` | `{ customer_id }` | `{ anonymized: true, replayed }` | Anonymizes the customer row and deletes its addresses idempotently |

Account-facing callers of `create_customer` must answer duplicate-email errors with the same public response as a new registration so callers do not disclose registered emails.

### Erasure Event Subscription

On activation, the plugin subscribes to `privacy.erasure_requested` (`{ request_id, customer_id, email_hash? }`). The handler runs idempotent anonymization for `customer_id` (setting `email` to `anonymized-<id>@anonymized.invalid`, `status` to `anonymized`, clearing `first_name`, `last_name`, `phone`, `marketing_opt_in`, and `email_verified_at`, recording `anonymized_at`, and deleting all addresses in one version-guarded batch), treats a missing customer row as already erased, and emits `privacy.erasure_completed` with `{ request_id, plugin: "customers" }`. The customers table does not declare `deleted_at` because that name is reserved by the PostgreSQL database plugin.
