---
'@robota-sdk/agent-local-host': patch
---

On Windows a process that has exited no longer counts as alive while someone still holds a handle to it, so stopping a runtime ends once the runtime has. A control pipe whose peer hangs up ends as a socket does, so a control that closed before replying is reported as that. A request to the workspace-root broker, and the broker itself, take how long the other side may stay silent.
