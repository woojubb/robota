---
'@robota-sdk/agent-framework': minor
---

Four limits of this package are refused where they are given when a timer cannot hold them: each takes a whole number of milliseconds from 1 to 2147483647. `Infinity` or a longer number used to end the wait after one millisecond.

- `idleGraceMs` of `SessionPool`, and `pool.idleGraceMs` of `startRuntimeHost`, which refuses it before it builds a session. Zero is refused too.
- `timeoutMs` of a `createGitProcess` run. The run rejects before git is started. Zero, a negative number and `NaN` used to run git without a limit; leave the option out for two minutes.
- `toolCallHandoff.thresholdMs`, when the session is built. For no handoff, give no policy.
- `timeout` of the `BackgroundProcess` tool, which answers with an error that names it. Zero still sets no limit, and the tool's description says so now.
