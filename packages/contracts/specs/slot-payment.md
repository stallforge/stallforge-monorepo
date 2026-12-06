# Payment slot contract (version 0.3.0, experimental)

A payment provider. Several can be active at once and the host picks one per order by plugin name.

The slot has mode `multi`. Built-in default: manual payment provider.
This file is generated from `slot-shapes/payment.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `createSession` | Open a payment session for an order. | `order_id: id`, `amount: minor`, `currency: currency`, `capture_method: enum:automatic,manual`, `test_mode?: bool` | `session_id: id`, `status: enum:created,requires_action,pending,authorized,captured,declined,canceled,refunded`, `client?: map\|null` | `bad_input`, `not_configured` |
| `authorize` | Pay a session with a provider token. | `session_id: id`, `token?: string`, `provider_payload?: map` | `status: enum:created,requires_action,pending,authorized,captured,declined,canceled,refunded`, `code: string\|null`, `redirect_url: string\|null` | `not_found`, `bad_input`, `not_configured` |
| `completeAction` | Finish a payment that needed an extra step such as 3-D Secure. | `session_id: id` | `status: enum:created,requires_action,pending,authorized,captured,declined,canceled,refunded` | `not_found`, `bad_input` |
| `capture` | Capture an authorized payment, all of it or part. | `session_id: id`, `amount?: minor` | `status: enum:created,requires_action,pending,authorized,captured,declined,canceled,refunded`, `captured: minor` | `not_found`, `bad_input`, `not_supported` |
| `voidPayment` | Cancel a payment that is not captured. | `session_id: id` | `status: enum:created,requires_action,pending,authorized,captured,declined,canceled,refunded` | `not_found`, `not_supported` |
| `refund` | Refund part or all of a captured payment, once per refund key. | `session_id: id`, `amount: minor`, `refund_key: id` | `status: enum:created,requires_action,pending,authorized,captured,declined,canceled,refunded`, `refunded: minor` | `not_found`, `refund_rejected`, `bad_input`, `not_supported` |
| `getStatus` | Read the stored payment record. | `session_id: id` | `session_id: id`, `order_id: id`, `status: enum:created,requires_action,pending,authorized,captured,declined,canceled,refunded`, `amount: minor`, `currency: currency`, `captured: minor` | `not_found` |
| `handleWebhook` | Receive an inbound provider event and answer it. | `headers: map`, `body_text: text`, `body_base64: b64` | `status: int:100:599`, `body_text: text` | `bad_input`, `not_configured` |

## Examples

- `createSession`: input `{"order_id":"o1","amount":"1000","currency":"USD","capture_method":"automatic"}`, output `{}`
- `authorize`: input `{"session_id":"ps_1","token":"tok"}`, output `{"status":"captured","code":null,"redirect_url":null}`
- `completeAction`: input `{"session_id":"ps_1"}`, output `{"status":"captured"}`
- `capture`: input `{"session_id":"ps_1"}`, output `{"status":"captured","captured":"1000"}`
- `voidPayment`: input `{"session_id":"ps_1"}`, output `{"status":"canceled"}`
- `refund`: input `{"session_id":"ps_1","amount":"500","refund_key":"k1"}`, output `{"status":"refunded","refunded":"500"}`
- `getStatus`: input `{"session_id":"ps_1"}`, output `{"session_id":"ps_1","order_id":"o1","status":"created","amount":"1000","currency":"USD","captured":"0"}`
- `handleWebhook`: input `{"headers":{"x-signature":"abc"},"body_text":"{}","body_base64":"e30="}`, output `{"status":200,"body_text":"{}"}`

## Rules

- A refund beyond the captured amount fails with the error code `refund_rejected`. A plugin that lacks required settings fails with `not_configured`. All codes come from the closed list in `error-codes.json`.
- `refund_key` is the idempotency key for the refund. The same key twice returns the first result.
- The inbound webhook is declared in the manifest as `webhooks: [{ name, handler }]`. The host routes `POST /webhooks/<plugin>/<name>`, lowercases header names, passes the raw body unchanged as `body_text` and `body_base64`, and answers with the returned `status` and `body_text`.
- A webhook handler verifies the signature with the SDK `crypto.hmac` call, naming the secret setting, so the plugin never reads the secret. It removes duplicates with one `data.batch` call that holds a `row_absent` precondition on the provider event id, so the duplicate check and the state change are one atomic step.
- A webhook handler must answer the host before it makes any provider calls.
- The plugin emits `payment.status_changed` with `session_id` and `status` whenever its stored status changes. The event is declared in `events.emits` and described in `event-catalog.json`.
- A declined card is a result with status declined, not an error. Amounts are strings of integer minor units.
- Optional `client` on `createSession` holds only public values a storefront needs to open the provider's hosted flow (for example a provider order id and a public key id). It never carries a secret.
- `authorize` accepts optional `token` and optional `provider_payload`. A provider reads either. At least one must be present or the call fails `bad_input`.
- `pending` means the provider accepted an asynchronous method and has not confirmed it. It is neither authorized nor captured.
- Optional `test_mode` on `createSession` defaults to false. When true the provider must use sandbox credentials and must refuse with `not_configured` if it has none. A provider never switches mode by any other input.
- A provider that cannot void, capture or refund answers with `not_supported`. Plugin cases that expect that code from `voidPayment` create the session with `order_id` `no-void`.

## Events

- `payment.status_changed`
- `payment.refunded`
- `payment.dispute_opened`

## Plugin cases

- `create-session`: A new session has an id and a known status.
- `create-session-with-client`: A session may return an optional public client map or null for the storefront.
- `authorize-with-provider-payload`: Authorize may take a provider payload map instead of a token.
- `authorize-accepts-a-token`: Authorize with a token returns a known status without requiring a network call.
- `status-after-create`: The stored record repeats what the session was created with.
- `void-a-new-session`: A session that was never paid can be canceled.
- `unknown-session-fails-with-not-found`: Every handler that takes a session id refuses an unknown one with a listed code.
- `create-session-is-idempotent-per-order`: createSession called twice with the same order_id returns the same session_id.
- `capture-above-authorized-fails-bad-input`: capture with an amount above the authorized amount fails with bad_input.
- `refund-is-idempotent-per-refund-key`: refund with the same refund_key twice returns the first result.
- `refund-above-captured-fails-refund-rejected`: refund above the captured amount fails with refund_rejected.
- `void-authorized-cancels-or-not-supported`: voidPayment on an authorized session cancels or fails with not_supported.
- `authorize-without-usable-credentials-never-captures`: authorize with no usable token and no provider payload never answers captured.
