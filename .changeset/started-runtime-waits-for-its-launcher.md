---
'@robota-sdk/agent-local-host': patch
'@robota-sdk/agent-cli': patch
---

`startPlainRuntime` resolves to `{ id, eventPort? }` instead of the id: a runtime that was handed event grants reports the loopback port it serves them on, so a launcher can leave the choice of a free one to it.

A background session or daemon that is ready no longer gives up after ten seconds when the command that started it is slow to answer: it waits for as long as that command is there, and so does a secure one for the environment its launcher admits. A certified launch lists the runtime it started under its caller's deadline, and reports one that did not answer on its control in time as that, not as having no live registration.
