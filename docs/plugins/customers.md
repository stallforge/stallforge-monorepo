---
title: Customers plugin
section: Plugins
order: 55
---

# Customers plugin

The built-in customers plugin stores customer records and structured addresses for staff-managed accounts. Guest checkout does not need a customer row: address validation and email matching work with no customer present.

## Customer fields

| Field | Notes |
|-------|-------|
| `email` | Required; trimmed and lower-cased; unique per store; 3 to 254 characters with one at-sign |
| `first_name`, `last_name`, `phone` | Optional plain text |
| `status` | Defaults to `active` |

Admin routes: `POST|GET /customers`, `GET|PUT|DELETE /customers/:id`. Policies are `customers:write` and `customers:read`. A duplicate email is `conflict`.

## Address fields

Addresses belong to a customer. Every save stores a `formatted` snapshot built at write time.

| Field | Notes |
|-------|-------|
| `first_name`, `last_name`, `line1`, `city`, `postal_code`, `country` | Required |
| `company`, `line2`, `region`, `phone` | Optional |
| `country` | ISO 3166-1 alpha-2; checked against the bundled list |
| `region` | ISO 3166-2 form `CC-` plus 1 to 3 letters or digits; the `CC` prefix must match `country` |
| `formatted` | Snapshot: name, company, lines, `city region postal_code`, country name |

Admin routes: `POST|GET /customers/:id/addresses`, `PUT|DELETE /customers/:id/addresses/:addressId`. Deleting a customer deletes its addresses in one batch.

## Guest checkout and validation

`POST /addresses/validate` and the `validate_address` / `match_email` services take an address or two email strings and create nothing. Guest checkout places an order without inserting a customer row.

## Validation limit

The plugin registry has no address-validation slot, so validation is built into this plugin. The country is checked against the bundled ISO 3166-1 list. The subdivision is checked only for the ISO 3166-2 form (country prefix plus code), without a full subdivision list. A validation slot needs an owner decision and is not built here.

## Customer actor and session token

A customer is a separate actor type from staff, team, API key and partner. The runtime exposes an opaque bearer session token of the form `sfc_<id>.<secret>`: the secret is 32 random bytes in base64url, and only its SHA-256 hash is kept on the stored record. Verify returns `{ type: "customer", id }` or `null` without saying which check failed. Sign-in routes and screens are not part of the system yet; the model is proven at the token and authorize layer only. A customer actor holds no role assignments, so every permission-gated route denies; an authenticated-only policy allows any signed-in customer.
