---
'@robota-sdk/agent-cli': minor
---

A host that embeds the CLI can say how long a subagent worker may take to report that it is ready: `subagentReadyTimeoutMs` in `IStartCliOptions`. It holds in every mode. Without it, a worker has thirty seconds.
