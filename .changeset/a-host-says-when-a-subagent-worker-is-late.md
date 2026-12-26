---
'@robota-sdk/agent-cli': minor
---

A host that embeds the CLI can say how long a subagent worker may take to report that it is ready: `subagentReadyTimeoutMs` in `IStartCliOptions`. It holds in every mode. It is a whole number of milliseconds from 1 to 2147483647; the start refuses any other, 0 included, by that name. Without it, a worker has thirty seconds.
