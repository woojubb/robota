---
'@robota-sdk/agent-cli': minor
---

Embedding hosts can set `mcpStartupTimeoutMs` in `IStartCliOptions` to limit each MCP session's startup independently of tool calls. The default is ten seconds. A stdio authority can still shorten that limit.
