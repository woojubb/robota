---
'@robota-sdk/agent-framework': minor
---

Leaving a session has one bound and an outcome. `shutdownSessionBounded(session, message, { reason, startTimer })` is exported with its one limit, `RUNTIME_SHUTDOWN_TIMEOUT_MS`. It waits for the session's shutdown, ends the session's claim on its record in every case, and resolves with `finished`, `left` (the bound ended first) or `failed` (with the error) for the caller to say; before, a session left behind or a shutdown that failed was dropped without a word.

`startRuntimeHost` accepts `shutdown`, which shuts down the host's own session and every session of its pool, so a host can say what became of each.

`SessionSlot.replace`, the options of the `SessionSlot` constructor and `ISessionSlotOptions` are removed. Use `moveTo(next)` and then `shutdownSessionBounded` on the session it left.
