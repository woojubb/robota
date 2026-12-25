---
'@robota-sdk/agent-subagent-runner': patch
---

A subagent in a process of its own leaves once the hooks of its session have ended, a `Stop` hook for example. They ended with the process as soon as the answer was sent, or went on with nobody to report their failure. The answer still arrives as soon as there is one, and a cancelled subagent now ends its session, `SessionEnd` hooks included, before it leaves.

A job refused once its process exists, such as one for an unknown agent type, is a handle whose result rejects at once instead of a throw from `start`, and `released` says when the process is gone. After a stop it also waits for what the process had started, and a job that fails on a message it cannot accept now stops its process instead of leaving it running.
