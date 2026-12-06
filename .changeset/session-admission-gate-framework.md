---
'@robota-sdk/agent-framework': patch
---

A host can give sessions an optional `sessionActivity` admission. Every start of model work holds a permit from before it starts until it has fully settled; a start a person or client asks for fails clearly while the host refuses permits, and a wake, loop or goal iteration the session starts on its own is held untouched and runs once the host reopens. A runtime passes the admission to every session it builds. A session and a session pool can checkpoint their records durably, and refuse unless every session confirms the flush.
