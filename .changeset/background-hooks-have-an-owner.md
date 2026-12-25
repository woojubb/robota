---
'@robota-sdk/agent-session': patch
---

`Session.shutdown()` waits for the hooks that nothing awaited before it fires `SessionEnd`: `SessionStart`, `PreModelCall`, `PostModelCall`, `PermissionDecision`, `PostToolUse`, `PostCompact`, `Stop` and `StopFailure`. A `Stop` hook is no longer still running when the session has ended. `run()` returns before them as it did, and their failure is still only logged. The wait is as long as the hook's executor allows, 600 seconds by default for a command hook and 10 for an HTTP hook, so a host that has to leave sooner bounds its own wait.

`Session.whenBackgroundHooksSettled()` resolves once those hooks have ended.
