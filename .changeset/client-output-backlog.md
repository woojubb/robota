---
'@robota-sdk/agent-cli': patch
---

Bound pending replies when a client of `mcp serve` or `acp` keeps sending without reading. Keep reading both stdout and stderr to avoid a disconnection. On Windows, cleanup registered during the final stderr flush now runs before a handled protocol exit.
