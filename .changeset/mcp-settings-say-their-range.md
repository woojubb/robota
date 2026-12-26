---
'@robota-sdk/agent-cli': patch
---

`mcp.callTimeoutMs` takes a whole number of milliseconds from 1 to 2147483647, and `mcp.autoBackgroundMs` one from 0, which still turns the handoff off, to 2147483647. A call limit of 0 or above the longest was accepted and ended every MCP tool call at once. Such a value is now reported at the start with the file it is in, and like any other invalid value it discards that file's `mcp` object.
