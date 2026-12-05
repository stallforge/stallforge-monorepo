# Payment slot contract (version 0.1.0, experimental)

The payment slot has mode `multi`: several payment plugins can be active at once and the host picks one per order by plugin name. The built-in default is a manual provider that is not a plugin. A payment plugin has type `payment` and claims the slot `payment` with mode `multi`.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`.

## Handlers

| Handler          | Input                                                                        | Result                                                            |
| ---------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `createSession`  | `order_id`, `amount`, `currency`, `capture_method` (`automatic` or `manual`) | `session_id`, `status`                                            |
| `authorize`      | `session_id`, `token`                                                        | `status`, `code`, `redirect_url` (null unless action is required) |
| `completeAction` | `session_id`                                                                 | `status`                                                          |
| `capture`        | `session_id`, optional `amount`                                              | `status`, `captured` (string of minor units)                      |
| `voidPayment`    | `session_id`                                                                 | `status`                                                          |
| `refund`         | `session_id`, `amount`, `refund_key`                                         | `status`, `refunded` (string of minor units)                      |
| `getStatus`      | `session_id`                                                                 | the stored payment record                                         |
| `handleWebhook`  | `headers`, `body_text`, `body_base64`                                        | `status` (HTTP status), `body_text`                               |

`status` is one of `created`, `requires_action`, `authorized`, `captured`, `declined`, `canceled`, `refunded`.

## Rules

- A refund beyond the captured amount fails with the error code `refund_rejected`. A plugin that lacks required settings fails with `not_configured`. All codes come from the closed list in `error-codes.json`.
- `refund_key` is the idempotency key for the refund. The same key twice returns the first result.
- The inbound webhook is declared in the manifest as `webhooks: [{ name, handler }]`. The host routes `POST /webhooks/<plugin>/<name>`, lowercases header names, passes the raw body unchanged as `body_text` and `body_base64`, and answers with the returned `status` and `body_text`.
- A webhook handler verifies the signature with the SDK `crypto.hmac` call, naming the secret setting, so the plugin never reads the secret. It removes duplicates with one `data.batch` call that holds a `row_absent` precondition on the provider event id, so the duplicate check and the state change are one atomic step.
- The plugin emits `payment.status_changed` with `session_id` and `status` whenever its stored status changes. The event is declared in `events.emits` and described in `event-catalog.json`.
