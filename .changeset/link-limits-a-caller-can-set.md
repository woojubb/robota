---
'@robota-sdk/agent-transport': minor
---

`openSelectedOwnerLink` and `openSelectedSpawnerLink` take `timeoutMs`, the time the runtime has to admit the client; until now it was ten seconds whatever the caller allowed.

`answerSpawnerPair` takes its descriptor and its operations in an options object, together with `onFailure`: a runtime that cannot do the exchange is told why while the spawner still holds the pair. The spawner may end the runtime as soon as the pair closes, so a reason written after that could be lost. A reason has to be written synchronously. A caller that passes only the identity sees no change.
