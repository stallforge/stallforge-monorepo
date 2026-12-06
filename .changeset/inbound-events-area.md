---

'@stallforge/contracts': minor
'@stallforge/plugin-sdk': minor
---

Add `sdk.inbound.once({ event_id })` and the manifest capability `inbound:use`: a once-only claim for an inbound provider event, scoped to the calling plugin and the current store, answered the same way by the test kit's fake host.
