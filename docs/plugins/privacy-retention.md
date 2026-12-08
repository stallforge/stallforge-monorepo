---
title: Privacy Retention plugin
section: Plugins
order: 70
---

# Privacy Retention Plugin

The built-in privacy and retention plugin tracks customer erasure requests, stores retention policies and legal holds, records consent, and keeps an append-only privacy ledger. It never reads another plugin's tables. Each plugin anonymizes its own rows when it receives the erasure event.

## Erasure Flow

1. A customer deletion event (`customer.deletion_requested`) or a staff `POST /privacy/erasure-requests` creates one tracked request per customer and requested time.
2. When no legal hold and no keep-forever policy on the `customers` class blocks the request, the plugin emits `privacy.erasure_requested` with `request_id`, `customer_id`, and optional `email_hash`.
3. Plugins that hold personal data anonymize their own rows and emit `privacy.erasure_completed` with `{ request_id, plugin }`.
4. The request completes only when every plugin named in `expected_erasure_plugins` has reported.

## Expected Erasure Plugins

Setting `expected_erasure_plugins` is a comma-separated list of plugin names. The default is `customers,orders,customer-accounts,notification-templates,fulfillment-records,invoicing,returns`. An empty or malformed value keeps requests `pending` and surfaces `expected_erasure_plugins_empty` or `expected_erasure_plugins_invalid` in the status answer. Operators trim the list when a named plugin is not installed.

## Request Statuses

| Status | Meaning |
| --- | --- |
| `received` | Stored, not yet dispatched |
| `blocked` | Legal hold or keep-forever on customers |
| `pending` | Erasure event emitted, waiting for reports |
| `completed` | Every expected plugin reported; `completed_with` stores that list |

Completion covers rows linked to the customer id, and guest rows that match the email hash when the request carried one. Without a hash, unclaimed guest orders are not reached. The status answer repeats this in `completion_note`.

## Email Hash

The optional `email_hash` is the SHA-256 of the lowercased, trimmed email (64 lowercase hex characters). The account plugin computes it and sends it on the deletion event. This plugin forwards it unchanged, keeps it only on an open request, and clears it on completion. It never appears in the ledger, audit log, export, or status answer. The hash is pseudonymous, not anonymous: anyone holding a list of candidate addresses can test a guess against it.

## Routes

| Method | Path | Policy | Idempotency |
| --- | --- | --- | --- |
| `POST` | `/privacy/erasure-requests` | `privacy:erase` | required |
| `GET` | `/privacy/erasure-requests` | `privacy:read` | |
| `GET` | `/privacy/erasure-requests/:id` | `privacy:read` | |
| `POST` | `/privacy/erasure-requests/:id/retry` | `privacy:erase` | optional |
| `GET` | `/privacy/retention-policies` | `privacy:read` | |
| `PUT` | `/privacy/retention-policies/:data_class` | `privacy:write` | optional |
| `POST` | `/privacy/legal-holds` | `privacy:hold` | required |
| `GET` | `/privacy/legal-holds` | `privacy:read` | |
| `POST` | `/privacy/legal-holds/:id/release` | `privacy:hold` | optional |
| `POST` | `/privacy/consents` | `privacy:write` | optional |
| `GET` | `/privacy/customers/:customer_id/consents` | `privacy:read` | |
| `GET` | `/privacy/ledger` | `privacy:read` | |
| `GET` | `/privacy/customers/:customer_id/export` | `privacy:read` | |

## Retention Policies

Classes: `audit_logs`, `carts`, `sessions`, `customers`, `orders`, `files`. Actions: `keep`, `anonymize` after N days, or `delete` after N days (1 to 36500). A keep policy always returns warning code `keep_forever_personal_data` with the privacy-law text. Age-based pruning of business data is not run by this plugin.

The `get_retention_policy` service returns the stored policy or the unconfigured default for a class. Callers must list this plugin in `dependencies` and declare `plugins:call`.

## Legal Holds and Consent

Legal holds use a restricted `case_ref` pattern (no free text). An active hold on a customer blocks erasure until release; the reconcile job or `housekeeping.run` then dispatches the blocked request. A hold placed after the erasure event was emitted cannot recall that event.

Consent records store `granted`, `granted_at`, `withdrawn_at`, and `policy_version`. Every change appends a ledger entry. The customer id is treated as opaque; this plugin does not check that the customer exists.

## Privacy Ledger

The ledger is append-only inside this plugin: source code has no update or delete path for `privacy_ledger`, only `ledger.ts` names the table, and the manifest exposes one GET route. Database-level immutability is not provided. List with `GET /privacy/ledger` using `kind`, `customer_id`, `request_id`, `from`, `to`, `order`, `limit`, and `cursor`. Filters and sorts use the plugin's own indexed columns.

## Customer Export

`GET /privacy/customers/:customer_id/export` returns that customer's consents, erasure requests, legal holds, and the newest 200 ledger entries. When more ledger rows exist, `ledger_truncated` is true. The bundle holds ids and codes only. Other plugins export their own data through their own routes.

## Reconcile

The manifest job `reconcile-erasure` runs every five minutes in the host default scope. The plugin also subscribes to `housekeeping.run` so every store scope gets the same pass. Both paths are idempotent. This plugin prunes nothing.
