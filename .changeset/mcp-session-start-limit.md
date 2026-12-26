---
'@robota-sdk/agent-cli': minor
---

Embedding hosts can set `mcpStartupTimeoutMs` in `IStartCliOptions` to limit each MCP session's startup independently of tool calls. The default is ten seconds. A stdio authority can still shorten that limit.

Desk applies its startup limit once, to the session. Only cleanup remains bounded by the stdio authority's two-minute maximum.
