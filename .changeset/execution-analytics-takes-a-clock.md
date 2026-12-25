---
'@robota-sdk/agent-plugin': patch
---

`ExecutionAnalyticsPlugin` takes an optional clock, `now?: () => number`, from which it reads the start, the end and the duration of every run, provider call and tool call. The default is `Date.now`.
