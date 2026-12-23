---
'@robota-sdk/agent-core': patch
---

`@robota-sdk/agent-core/node` exports `parseProcessOwnerRecord`, which reads the owner a saved process record names, so a lock with a record of its own can be judged with `classifyProcessOwner` without a second reader.
