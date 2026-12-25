---
'@robota-sdk/agent-framework': patch
---

`InteractiveSession.shutdown()` resolves only once the running turn has ended with everything that finalizes it, so the saved record holds the whole turn and nothing of it writes to the workspace any more. A submission that is still being admitted when the shutdown begins is refused. A listener that throws while a turn is finalized no longer leaves the session held: the turn's handle rejects and the session goes on.

`abort()` and `shutdown()` stop a turn in any part of it: one stopped while its prompt is prepared ends as interrupted without a model call instead of failing, and one stopped after its model run no longer starts its goal's checks.

`ScriptedSessionHarness.submit()` and `submitPeer()` answer with the turn they submitted, not with the next turn that ends.
