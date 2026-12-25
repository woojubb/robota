---
'@robota-sdk/agent-cli': minor
---

A host that embeds the CLI can set a deadline for the runtime that `daemon start --spawner-fd` starts: `forwardedStartDeadline` in `IStartCliOptions`. Without it, the runtime has twenty seconds to become ready.
