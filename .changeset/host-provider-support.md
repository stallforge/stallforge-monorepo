---
"@stallforge/contracts": patch
"@stallforge/plugin-sdk": patch
"@stallforge/runtime": patch
---

- `slots.call` on a channel-scoped slot (`notification`) routes on `input.channel`: the claimant with that exact `scope_value` answers, then a claimant without one, otherwise `not_found`; a named `provider` is accepted when it is one of those claimants. The test kit routes the same way.
