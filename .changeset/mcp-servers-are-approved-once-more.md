---
'@robota-sdk/agent-cli': patch
---

Every MCP server that was approved before this version asks for its approval once more. The identity an approval belongs to no longer covers the `timeout` of a server definition, which was read and shown and never applied to a connection.
