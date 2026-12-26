---
'@robota-sdk/agent-cli': minor
---

A host that embeds the CLI can say how long a client of a secure runtime's control socket may take to complete the handshake of its link: `linkHandshakeTimeoutMs` in `IStartCliOptions`. It holds for the runtime's spawner and for its owner. It is a whole number of milliseconds from 1 to 2147483647; the start refuses any other by that name. Without it, a client has ten seconds.
