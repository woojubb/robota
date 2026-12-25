---
'@robota-sdk/agent-local-host': patch
---

A request to the workspace-root broker, and the broker itself, take how long the other side may stay silent; ten seconds stays the default. The trust service, the workspace fence, a broker start and the opening of a native owner take it too, and pass it to every request they make, the ones that block their caller included.
