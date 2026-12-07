---
"@stallforge/contracts": patch
"@stallforge/plugin-sdk": patch
"@stallforge/runtime": patch
---

- `slots.call` on a channel-scoped slot (`notification`) routes on `input.channel`: the claimant with that exact `scope_value` answers, then a claimant without one, otherwise `not_found`; a named `provider` is accepted when it is one of those claimants. The test kit routes the same way.
- `network.fetch` fills `{{secret.<key>}}` placeholders in request header values only; the same text in a request body or URL is now sent unchanged as plain text, on the host and in the test kit. Move a secret that was sent in a body into a header.
