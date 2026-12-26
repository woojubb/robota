---
'@robota-sdk/agent-transport': minor
---

`isOverPendingBudget` is no longer exported. It was exported for the binary frames of this package's own WebSocket carrier, which are now judged by the same shared check as its text frames, with the same limits: 8 MiB unwritten, or two minutes without draining. A host gives a connection its limits with `createOutboundDelivery`.
