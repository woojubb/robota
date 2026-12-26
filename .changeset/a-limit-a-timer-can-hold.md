---
'@robota-sdk/agent-core': minor
'@robota-sdk/agent-subagent-runner': minor
---

`requireTimerLimit(option, ms)` says whether a limit may be handed to a timer: a whole number of milliseconds from 1 to `LONGEST_TIMER_MS` (2147483647). It returns the limit unchanged, or throws a `ConfigurationError` that names the option and the value. A timer fires at once for zero, a negative number, `NaN`, `Infinity` and a number above the longest.

`ChildProcessSubagentRunner` refuses such a `handshakeBudgetMs` when it is made. Zero, a negative number and `NaN` used to stand for thirty seconds, and `Infinity` or a number above the longest gave a worker one millisecond. Leave the option out for thirty seconds.
