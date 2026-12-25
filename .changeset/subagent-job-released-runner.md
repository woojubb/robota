---
'@robota-sdk/agent-subagent-runner': patch
---

The handle of a child-process job has `released`, so a caller that continues a finished fork can wait until its record has no writer instead of asking again and again. It settles once the child has exited and its channel has closed, or never started, and the record lease and the sandbox and sealing-key watches are let go.

These watches now end where the lease ends. An error of a child that still runs, such as a signal that could not be sent, no longer ends them, so that child keeps following the parent's sandbox and sealing key.
