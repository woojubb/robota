---
'@robota-sdk/agent-mcp': minor
---

Keep app-only tools out of model catalogs when a host or server does not support MCP Apps. Both protocol versions now honor valid audience restrictions even when a tool view is missing or invalid. Hosts that build their own tool lists from raw discovery can use `isMCPToolVisibleToModel` before registering a tool.
