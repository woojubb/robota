---
'@robota-sdk/agent-framework': minor
---

A project's session writer markers and checkpoint writer leases are files their holder keeps locked, from `@robota-sdk/agent-os/node-lock`. A project session or a checkpoint turn whose process was killed is free at once, a holder that runs is never displaced, and a forced release of a record that is being replaced is refused instead of answered with "busy".

No lock file is kept beside a marker any more: `claims/<id>.guard` and `.writer/active.guard` are no longer written, a released lease leaves its `.writer` directory empty, and a deleted project session leaves nothing in `claims`. A sealing migration leaves a record whose writer is alive or unknown and seals one whose writer is gone.

A writer marker an earlier version left reads as unknown: its session or checkpoint turn stays refused until the marker is released by force or removed by hand.
