---
'@robota-sdk/agent-session': patch
---

`Session.shutdown()` resolves only when no hook of the session runs any more. Beside `SessionEnd`, which fires as soon as the record is saved, it now waits for the hooks that nothing awaited: `SessionStart`, `PreModelCall`, `PostModelCall`, `PermissionDecision`, `PostToolUse`, `PostCompact`, `Stop` and `StopFailure`. One of them that is slow delays only the end of `shutdown()`. `run()` returns before them as it did, and their failure is still only logged. The wait is as long as the hook's executor allows, 600 seconds by default for a command hook and 10 for an HTTP hook, so a host that has to leave sooner bounds its own wait.

`Session.whenBackgroundHooksSettled()` resolves once those hooks have ended.
