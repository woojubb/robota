---
'@robota-sdk/agent-mcp': minor
---

A limit a host gives is refused with a `ConfigurationError` that names it when a timer cannot hold it: anything but a whole number of milliseconds from 1 to 2147483647. A timer fired at once for such a number, so `Infinity` or a very long limit meant one millisecond. `MCPConnectionSupervisor` refuses its `timeouts`, `backoff.initialMs` and `backoff.maxMs` when it is made, `openMcpSession` its `timeouts`, and a session a request's `timeoutMs` or `perRequestTimeoutMs` before the request is sent. `runMCPOAuthLogin` refuses `callbackTimeoutMs` before it asks the server anything, `startOAuthCallbackServer` its `timeoutMs`, and `createFileOAuthRefreshLock` its `timeoutMs` and `pollMs`. A supervisor does not retry an open that fails with a `ConfigurationError`.

A server definition no longer has a `timeout`: it was read and shown, and no connection ever applied it. An entry that still names one connects as before, and the key is ignored like any other unknown key. The definition fingerprint no longer covers it, so every approval given before this version has to be given once more. The limits of a connection stay with the host.
