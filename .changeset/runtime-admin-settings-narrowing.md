---
"@stallforge/runtime": minor
---

- Settings routes let staff set declared plain settings and write-only secrets for a plugin or core.
- Provisioning routes create tenants and stores behind the tenancy mode gate with required idempotency keys.
- Number series routes let operators define and list series used for order and invoice numbers.
- The `admin` command calls those routes with a token from a file.
- Role assignments can carry a narrowing to regions or sales channels enforced by the authorizer.
