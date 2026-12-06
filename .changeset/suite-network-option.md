---

'@stallforge/plugin-sdk': minor

# plugin-sdk package only

---

Add a `network` test-harness option (`fetchImpl`, `allowLoopback`) to `runSlotSuite`, `runPluginCases` and the testkit adapter's `create`, so a provider plugin's outbound calls can be answered by a fake provider. Anything other than those two keys is a `TypeError`.
