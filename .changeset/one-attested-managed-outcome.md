---
'@robota-sdk/agent-core': minor
'@robota-sdk/agent-session': patch
---

A managed turn ends in one attested outcome and one settlement. `IManagedRunProvider.run` resolves `TManagedTurnOutcome` (a reply, an interruption of the host's own cancel, or a rejection by the model service before any reply or tool activity) as plain data the host reads without running provider code, and rejects only for what it cannot attest; a thrown value becomes a typed provider failure by its data. A rejection is recorded as a provider failure under the host's own sentence, so a 403 reaches the wire classification as an authentication failure, and the host hands the Session one `IManagedTurnSettlement` through `IManagedTurnAdmission.settle`, listing the frames and actions its journal acknowledged, a frame a cancel cut included. `advanceManagedBinding` and `managedFailureRecord` are exported.

Removed from `@robota-sdk/agent-core`: `ManagedTurnInterruptedError` (return `{ kind: 'interrupted' }`), `IManagedTurnHost.settleFailure` and `IManagedTurnFailure` (return `{ kind: 'rejected' }`), `TManagedTurnResult` (return `{ kind: 'completed' }`), and the admission callbacks `onInterrupted` and `onSettledFailure` (implement `settle`). The `managedTurnOutcome` message metadata key is gone; a rejected turn's message carries `providerError`. The Session keeps a live continuation after an interrupted or rejected settlement and ends it for a thrown failure, whatever wraps the error on its way.
