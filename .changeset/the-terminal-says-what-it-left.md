---
'@robota-sdk/agent-ui-terminal': minor
---

The terminal says when a session it leaves had not finished shutting down in time, or when that shutdown failed: in the new transcript after a session switch, and on stderr after the last frame when the program ends. Before, the end of that session's last turn could be missing without a word.

`TuiInteractionChannel.stop()` resolves with what became of the session. `shutdown()` no longer takes `timeoutMs`: the wait is the framework's own.
