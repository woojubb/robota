---
'@robota-sdk/agent-cli': patch
---

MCP server approval, MCP skill consent and hosted desktop authority writes refuse a competing writer. When a local writer dies holding its marker, the next write can proceed without manually deleting its lock.
