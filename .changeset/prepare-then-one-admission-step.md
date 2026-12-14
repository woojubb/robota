---
'@robota-sdk/agent-core': minor
'@robota-sdk/agent-session': minor
---

A managed turn is prepared, then admitted in one step, and enters through its own method. `IManagedRunProvider.prepare(input, signal)` replaces `run` and `validateConfig`: it answers `{ kind: 'ready', turn }` (the turn's `run(host)` resolves the attested outcome) or `{ kind: 'refused', reason: 'connection-ended' | 'provider' }`, and changes nothing a refused or cancelled turn would have to undo. `IManagedTurnInput` is now `history`, `prompt`, `tools`, `model`, `binding` and `restart`; the prompt is no longer part of the history it is prepared against, and `options`, `messages`, `restartPosition` and `checkpointNativeRestart` are gone. `IManagedTurnAdmission` is `check`, `assertActive`, `begin` and `settle`; `assertHistory` and `beforeNativeInput` are removed, and `begin` runs in the same synchronous step as, and immediately before, the commit of the turn's user message.

`ConversationAgent.runManagedTurn(input, admission, options)` replaces `IRunOptions.managedTurn`; its options type `IManagedRunOptions` is exactly what the managed option table honours, and `run()` on a managed agent refuses by capability. A preparation that finds its connection ended refuses the turn with `ManagedTurnRefusedError` and reason `connection-ended`. A cancelled turn that kept no partial now commits an empty interrupted assistant message of the host's own, which its settlement names. The scripted managed provider and conformance cases follow the new port (`TManagedRunStep`, a `preparing` option, `started()`), and the managed run harness takes an `admission` override.

The Session retires a saved restart position inside `begin` instead of before the prompt hooks: a Session lost during the hooks restarts from the position, one lost after `begin` is refused. A connection that ended during preparation leaves the saved prefix as the only way to continue.
