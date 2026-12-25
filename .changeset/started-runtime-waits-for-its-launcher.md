---
'@robota-sdk/agent-local-host': patch
'@robota-sdk/agent-cli': patch
---

A background session or daemon that is ready no longer gives up after ten seconds when the command that started it is slow to answer: it waits for as long as that command is there, and so does a secure one for the environment its launcher admits. A certified launch lists the runtime it started under its caller's deadline, and reports one that did not answer on its control in time as that, not as having no live registration.
