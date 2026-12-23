---
'@robota-sdk/agent-framework': patch
---

When a model fallback chain compacts a conversation, it passes over a model that accepts less input than the primary, even when that model's context window is as large.
