---
'@robota-sdk/agent-core': minor
---

A managed tool receipt now carries the tool message the host committed instead of the raw tool result. `IManagedToolReceipt.result` is removed; `IManagedToolReceipt.observation` holds the committed message content, its parts (including the source attribution) and whether it reports an error, so a provider reads exactly what the model reads, the omission notice near the context limit included.
