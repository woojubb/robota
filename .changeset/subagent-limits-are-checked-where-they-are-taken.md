---
'@robota-sdk/agent-subagent-runner': minor
---

`ChildProcessSubagentRunner` refuses a `killGraceMs` that is not a whole number of milliseconds from 1 to 2147483647, with a `ConfigurationError`, when it is made. Zero, a negative number, `NaN`, `Infinity` and a number above the longest used to leave a cancelled worker no time to end by itself. Leave the option out for 2000.

A job whose `timeoutMs` is no such number is refused by `preflight` and `start`, before a worktree or a worker exists for it. `Infinity`, a negative number and a number above the longest used to end the job as timed out at once, and `NaN` was read as no limit. Zero is still no limit.
