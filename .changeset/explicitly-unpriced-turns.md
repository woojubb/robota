---
'@robota-sdk/agent-framework': patch
'@robota-sdk/agent-product': patch
---

The session cost command preserves an explicitly unknown turn cost. It no longer estimates that turn from aggregate input and output counts without a verified per-request split.
