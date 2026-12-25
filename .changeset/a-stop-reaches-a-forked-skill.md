---
'@robota-sdk/agent-framework': patch
---

A forked skill that a command runs stops with the session. `abort()` and `shutdown()` stop it as they stop a turn: it ends as interrupted, with an `interrupted` event, and a shutdown is over only once it has ended. Before, neither reached it, and it went on running tools and writing to the conversation after the session was shut down.
