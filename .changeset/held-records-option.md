---
'@robota-sdk/agent-session': patch
---

`NodeSessionStore` takes `maxHeldRecords`: how many records a store that seals remembers so it can save them while the keys are locked, beside those of the sessions it runs. It stays 32 when not given. `StoredSessionRecords` takes it with the refusal words, and `IStoredSessionRecordsOptions` names both.
