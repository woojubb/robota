---
'@robota-sdk/agent-mcp': patch
---

A session that fails at the legacy handshake because the service answered with an HTTP error now keeps that status in `MCPSessionError.details.status`, as the stateless path already did, so `classifyMcpFailure` reads it. The new `httpStatusOfMcpFailure` returns the status a service answered a failure with, through an `MCPSupervisorError`, or `undefined` when no answer came, so a caller can tell a refusal from a service it could not reach.
