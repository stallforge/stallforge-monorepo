# Secret placeholders are filled in request headers only

- Status: accepted
- Author: maintainers
- Date: 2026-12-07
- Affects: SDK surface (host network area), test kit

## Summary

`sdk.network.fetch` fills a `{{secret.NAME}}` placeholder in request header values only. The same text in a request body or in the URL is sent unchanged, as plain text. Plugins still never read a secret value: `settings.get` on a secret setting keeps throwing `secret_not_readable`, and no capability, manifest field or SDK method is added. The host keeps redacting every known secret of the plugin from the answer.

## Motivation

Today the host network area (`packages/runtime/src/host/network.mjs`) and the test-kit fake host (`packages/plugin-sdk/src/host-fake.mjs`) run the placeholder fill on every header value and also on the request body.

Filling bodies causes two problems:

- A body often carries text that a customer or an operator typed, such as an email subject, a message body or an address line. If that text contains `{{secret.api_key}}`, the host replaces it with the key and sends the key to the remote service inside content that the service stores, logs or shows to someone else.
- A plugin can choose where in a payload a secret lands, which makes the rule "the plugin never handles a secret" harder to reason about.

Providers take credentials in headers (`Authorization: Bearer ...`, `Authorization: Basic ...`). The only plugin in this repository that uses a placeholder, `plugins/payment-razorpay`, puts it in the `Authorization` header. Email provider plugins that call an HTTP API need the same and nothing more.

## Detailed design

### Host

In `packages/runtime/src/host/network.mjs`:

- The header loop keeps calling the placeholder fill on each header value.
- The body line becomes `const body = init.body;`. A body that contains placeholder text is sent byte for byte as given.
- The URL never passes through the placeholder fill, as today. A test keeps it that way.
- The body checks stay as they are: a non-string body answers `bad_body`, and a JSON body still goes through the shape check.
- The file's header comment says secrets are filled into request headers by the host, never into a body or a URL, and redacted from the answer.

The edit to this file touches only the body line and the header comment. It lands after the dynamic egress change to the same file, which owns every other line touched in that round.

### Refusal paths (unchanged)

All of these are raised inside the header fill through the vault, before any request leaves:

- A header placeholder naming a setting the manifest does not declare as a secret answers `unknown_setting`.
- A declared secret with no stored value answers `secret_not_set`.
- A non-string header value answers `bad_header`.

No error text carries a secret value.

### Answers (unchanged)

Response headers and the response body are redacted for every known secret of the calling plugin: an echoed value comes back as `[redacted]`.

### Test kit

The fake host's `networkFetch` mirrors the rule: header values are filled, the body is passed on as given, and the URL is never filled.

### Other secret uses (unchanged)

`sdk.crypto.hmac` still takes a secret setting name and reads the value inside the host. This RFC does not change it.

### Guardrail, not a sandbox

This narrows where the host writes a secret. It does not stop a plugin from sending a secret in a header to any domain it is approved to reach, and the plugin still chooses the header name. The approved domain list and the operator's approval of the plugin remain the controls.

### Files

- `packages/contracts/rfc/0015-secret-substitution-headers-only.md`
- `packages/runtime/src/host/network.mjs`
- `packages/plugin-sdk/src/host-fake.mjs`
- `packages/runtime/docs/host-areas.md`

## Breaking change

Behavior only. A request body that holds a placeholder is no longer filled and is sent as plain text. No stable entry in `public-surface.json` changes, and no capability, manifest field, SDK method or error code is added or removed.

## Migration notes

A plugin that sent a secret inside a request body moves it to a header (for example `Authorization: Bearer {{secret.api_key}}`). A provider that only accepts a credential in the body or the URL cannot be reached with a host-held secret after this change. No plugin in this repository sends a placeholder in a body or a URL.

## Alternatives

1. **A capability that lets a plugin read its own secrets.** Rejected: it widens what a plugin holds, and a value read into plugin memory can end up in logs, errors or answers that the host cannot redact.
2. **Keep filling bodies.** Rejected: customer-typed text in a body can carry the placeholder and leak a key to the remote service.
3. **Refuse a body or URL that contains placeholder text.** Not chosen: customer text may contain the placeholder by accident or on purpose, and refusing would let that text block a send. Passing it through as plain text keeps the send working and the key out of the payload.
4. **Fill only an allow-list of header names (for example `Authorization`).** Not chosen in this draft: providers use several header names for keys (`X-Api-Key`, `Api-Key`). See the open questions.

## Discussion period

Draft, started 2026-12-07. Waiting for the owner decision. Open questions:

1. **Silent pass-through.** A placeholder in a body or URL goes out as literal text with no error and no log line, so a plugin author who expected a fill sees only the provider's rejection. Accept, or log a warning line (without the value) when a body or URL contains placeholder text?
2. **Customer text in header values.** A plugin that copies customer text into a header value (for example a reference or subject header) still gets that text filled, so the leak this RFC closes for bodies stays open for such headers. Accept and document "never put untrusted text in a header value", or limit filling to an allow-list of header names, or to header values that consist of nothing but one optional scheme word and the placeholder?
3. **Providers that need the key in the body or URL.** After this change such a provider cannot be used with a host-held secret. Accept that limit for now?

Accepted by the owner on 2026-12-07. Answers:

1. A placeholder in a body or URL goes out as literal text with no error and no log line.
2. Header filling stays as drafted, with no allow-list of header names and no rule on the shape of a value. The host network docs state that untrusted text must never go into a header value.
3. A provider that needs the key in the body or URL cannot be used with a host-held secret for now.
