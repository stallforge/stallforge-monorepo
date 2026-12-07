---
"@stallforge/contracts": patch
"@stallforge/plugin-sdk": patch
"@stallforge/runtime": patch
---

- Add manifest capability `network:fetch_dynamic` (requires `network:fetch`) so a plugin can call any public https host; the host resolves the name once, refuses any blocked answer and connects to the checked address.
- Add the shared address guard `isBlockedAddress` and `isBlockedHostName` in `@stallforge/contracts`, now used by the host and the test kit; it also blocks hex IPv4-mapped IPv6, NAT64, 6to4, Teredo, site-local and the reserved IPv4 ranges for declared domains.
