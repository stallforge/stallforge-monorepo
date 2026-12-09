---
"@stallforge/registry-tools": minor
---

Rebuild every plugin version from its tagged source in a process with no network, no secrets and an empty environment, and stop publishing when its bundle hash differs from the entry about to be signed. Adds the `rebuild fetch` and `rebuild run` commands, and a `rebuild` job that the signing job of the registry template waits for.
