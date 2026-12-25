---
'@robota-sdk/agent-core': patch
---

A command hook that times out reports it once its process has ended or been sent `SIGKILL`, instead of at once. A process that left as soon as its hooks had settled, such as a subagent's, never sent the `SIGKILL` that follows two seconds after the `SIGTERM`, so a hook that ignores `SIGTERM` went on running, also in a worktree that was then removed.
