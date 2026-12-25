---
'@robota-sdk/agent-mcp': patch
---

`MCPConnectionSupervisor.whenBackgroundSettled()` resolves once the work the supervisor started on its own is over: a `list_changed` refresh, an idle close, a scheduled reconnect attempt. `getLastKnownGood()`, `lastRefreshFailure`, `lastCloseFailure` and `getState()` then show what it left, so a host no longer has to poll them.
