---
"@stallforge/orders": patch
---

Cancel is allowed only while fulfillment is still unfulfilled; a failed payment status update after a void failure is recorded in the audit log.
