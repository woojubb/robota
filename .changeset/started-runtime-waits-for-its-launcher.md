---
'@robota-sdk/agent-cli': patch
---

A background session or daemon that is ready no longer gives up after ten seconds when the command that started it is slow to answer: it waits for as long as that command is there. A secure one that starts but does not answer on its control in time is reported as that, not as having no live registration.
