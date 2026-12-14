---
'@robota-sdk/agent-core': minor
'@robota-sdk/agent-session': minor
---

A managed-run provider declares its continuation as one value: `continuation` is `{ mode: 'fresh' }`, `{ mode: 'live', release }` or `{ mode: 'restartable', release, position, sealed }`. The host calls `release(connectionId)` once for each connection it ends (a clear, a rewind, a begun turn that ends unattested, a connection a preparation reported as ended, shutdown) and `sealed(binding)` once the host acknowledged saving the position `position(binding)` proved. `isolatesHelperRequests` is a required boolean and `stopWithinMs` and `close()` are required; `restartFromCheckpoint`, `captureRestartPosition`, the optional `continuation: 'live-process'`, `dispose` and the optional `close` are removed. The scripted managed provider takes `continuation: 'fresh' | 'live' | 'restartable'` and reports the connections released and positions sealed.

`Session.invalidateManagedContinuation()` is replaced by `Session.endManagedContinuation(ended)`. A managed turn refused because its conversation's continuation ended now throws `ManagedContinuationEndedError` (code `MANAGED_CONTINUATION_ENDED`) carrying `ended`: `turn-unattested`, `provider-state-gone`, `history-changed`, `tools-changed`, `workspace-rewound` or `restart-unavailable`, in place of an `EXECUTION_RECOVERY_REQUIRED` refusal with only a message.
