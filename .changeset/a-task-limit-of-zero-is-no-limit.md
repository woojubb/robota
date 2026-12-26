---
'@robota-sdk/agent-executor': minor
---

A `timeoutMs` of 0 on a scheduled task means no limit, as it does on a process task. Every firing with a shell command was killed as soon as it had started.

A time limit no timer can hold is refused where it is taken, with a message that names it. It has to be a whole number of milliseconds from 1 to 2147483647, or 0 for no limit:

- `agentIdleTimeoutMs` and `agentMaxRuntimeMs`, when `BackgroundTaskManager` or `SubagentManager` makes its watchdogs.
- `timeoutMs` of an agent, process or scheduled request, and `idleTimeoutMs` and `maxRuntimeMs` of an agent request, when the task is spawned: `spawn` rejects with a `BackgroundTaskError` of the category `validation`, and no task is made.

`createManagedShellProcessRunner` refuses such a `killGraceMs` too, and 0 with it: leave the option out for two seconds.

`Infinity` and a number above the longest used to end the work after a millisecond, and a negative number meant no limit for an agent and no time at all for a process.
