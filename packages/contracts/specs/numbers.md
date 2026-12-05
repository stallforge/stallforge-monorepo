# Number series (version 0.1.0, experimental)

Documents such as invoices and credit notes carry a human-readable number from a series. A number is issued once, is never reused and is never edited. `src/numbers/reference-series.mjs` is the in-memory reference and `types/numbers.d.ts` holds the shapes. A plugin reaches a series through the SDK area `numbers` and the capability `numbers:use`.

## 1. Series definition

| Field          | Rule                                                                                               |
| -------------- | -------------------------------------------------------------------------------------------------- |
| `name`         | lowercase letters, digits and `_`, starting with a letter, up to 40 characters                     |
| `prefix`       | optional, up to 20 characters from letters, digits and `. _ / -`                                   |
| `include_year` | true puts the year and a hyphen between the prefix and the value                                   |
| `pad_width`    | 1 to 12; the value is padded with zeros on the left to this width                                  |
| `start`        | at least 1; the first value of the series                                                          |
| `scope_level`  | `store`: one counter per tenant and store. `tenant`: one counter shared by every store of a tenant |

The number is `<prefix><year>-<value padded>`. For prefix `INV-`, the year on, width 6 and value 42 in 2026 it is `INV-2026-000042`. With no prefix and the year off it is `000042`. The year is the calendar year of the issue time in the time zone the host is configured with (UTC when none is set). The counter does not reset at a year change: the value keeps counting, so a number is unique in its series without the year.

## 2. Allocation

`allocate` takes `series`, `document_type` and `document_id` and returns `series`, `number`, `value`, `issued_at` and `created`.

- It is idempotent per document: the same `document_type` and `document_id` get the same number back with `created: false`, as long as that number is not void. After the number was voided the same document gets a new number.
- A number is never reused, also not after a void and not after a restart.
- A series that does not exist in the caller's scope fails with `not_found`. Two stores can each define a store-level series with the same name; they are independent. A tenant-level series is found from every store of its tenant.
- A host allocates inside the caller's transaction, so a rolled-back transaction consumes no value and issues no number. A plugin has no transaction handle, so `sdk.numbers.allocate` runs in its own transaction; whether an allocation may join `data.batch` is not decided.

## 3. Void

`void` takes `series`, `number` and a `reason` and returns `voided: true` and `voided_at`. It records the time and the reason on the issued row and never removes the row. Voiding a number that is already void fails with `conflict`; an unknown series or number fails with `not_found`. An issued row changes only by this one void.

## 4. Errors

| Code             | When                                                                               |
| ---------------- | ---------------------------------------------------------------------------------- |
| `bad_input`      | the definition, a document id or a reason is not valid                             |
| `not_found`      | the series or the number does not exist in the caller's scope                      |
| `conflict`       | a series with that name already exists in the scope, or the number is already void |
| `internal_error` | the host did not supply a tenant and a store scope                                 |
