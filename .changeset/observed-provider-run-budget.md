---
'@robota-sdk/agent-core': patch
'@robota-sdk/agent-plugin': patch
---

Enforce configured session budgets before a new turn begins. Accrue observed billed amounts and per-request estimates, including prompt-cache rates. Requests without a verified price leave the known spend unchanged.
