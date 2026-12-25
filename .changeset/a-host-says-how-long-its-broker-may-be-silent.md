---
'@robota-sdk/agent-cli': minor
---

A host that embeds the CLI can say how long the workspace-root broker may stay silent on a request: `brokerTimeoutMs` in `IStartCliOptions`. It holds for every request of the process: workspace trust, a secure attach, the folder a secure runtime serves, MCP servers and launch links. Without it, a request has ten seconds.
