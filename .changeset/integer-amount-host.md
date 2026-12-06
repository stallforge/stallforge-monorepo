---

'@stallforge/contracts': minor
'@stallforge/plugin-sdk': minor
---

Add the optional manifest field `network.integer_amount_host`: for JSON request bodies to that one declared host, a non-negative integer in a field named `amount` passes the money check. Floats, other money fields and every other host stay refused, and the test kit's fake host answers the same way.
