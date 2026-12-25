---
'@robota-sdk/agent-cli': minor
---

A host that embeds the CLI can say how long the workspace-root broker may stay silent on a request: `brokerTimeoutMs` in `IStartCliOptions`. It holds for every request of the process: workspace trust, a secure attach, the folder a secure runtime serves, MCP servers and launch links. A host of the desktop controller says it in `IDesktopCliControllerOptions`, for the approval of a folder. Without it, a request has ten seconds.
