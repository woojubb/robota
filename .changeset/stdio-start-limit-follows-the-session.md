---
'@robota-sdk/agent-mcp': patch
---

A stdio authority without `startupMs` no longer ends a session's start after ten seconds: `timeouts.startupMs` of the session is then the limit, as it is over HTTP. An authority that names `startupMs` still shortens it.
