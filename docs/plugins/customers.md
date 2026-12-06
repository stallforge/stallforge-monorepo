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
