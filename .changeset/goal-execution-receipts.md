---
'@robota-sdk/agent-interface': patch
'@robota-sdk/agent-framework': patch
---

Require a successful tool execution receipt before a goal completion report can satisfy a goal, including when providers reuse tool call IDs across rounds.
