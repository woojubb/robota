---
'@robota-sdk/agent-cli': patch
---

Keep a native-runtime conversation going after a tool whose result carries attribution, as every MCP tool result does: only the system text and the new prompt are sent to the native runtime, so only they must be plain text.
