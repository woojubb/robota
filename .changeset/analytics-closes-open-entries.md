---
'@robota-sdk/agent-plugin': patch
---

The execution analytics plugin closes every operation still open when a turn fails, not only the first one, so a provider or tool call that the error cut short is recorded as failed instead of staying active.
