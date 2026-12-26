---
'@robota-sdk/agent-core': minor
---

A limit that no timer holds is refused where it is taken, by the name of its option: anything but a whole number of milliseconds from 1 to 2147483647. A timer fires at once for zero, a negative number, `NaN`, `Infinity` and a number above that, so a very long limit was no time at all; a fraction is refused too. Among the options:

- `timeout` and `retryDelay` of `LocalExecutor`, when it is made. A `retryDelay` of 0 is no delay. A `timeout` given as `undefined` is its default, where it used to be one millisecond.
- `timeoutMs` of `fetchWithEgressPolicy` and `postWithEgressPolicy`, before the host is looked up.
- `timeout` of `execFileInChildSession`, before the program starts, whether or not children have their own session. A `timeout` of 0 is no limit, as for `execFile`.
- `intervalMs` of `startPeriodicTask`, and `buffer.flushInterval` of `EventEmitterPlugin`, where 0 used to run the task every millisecond.

A command or HTTP hook whose `timeout` in seconds comes to such a number is not started. It reached no verdict, so `PreToolUse` refuses the call as before, and the reason now names the `timeout`. A fraction of a millisecond is rounded up.

A pending provider charge whose `withinMs` is `Infinity` or longer than a timer holds is waited for as long as a timer holds, about 24 days, instead of being given up at once.
