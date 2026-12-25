---
'@robota-sdk/agent-transport': minor
---

A device that stays connected and stops reading loses its link. Messages between two of a user's devices had a limit each and none on what waits, so `IDeviceMeshLink.send` to a device that stopped reading made this side hold messages without bound. The link now has the budgets of a session's connection: above 8 MiB unwritten, or when a message finds the channel not drained for two minutes, it ends.

`IDeviceMeshLink.closeCause` says why a link ended, a `MeshLinkEndedError`, from the moment the `onClose` handlers run. `TMeshLinkEnd` has a new value for such a peer, `stalled`.

A backpressure reading that throws is reported to the error handler given to `createOutboundDelivery`, as a send that throws is, and no longer leaves the call that sent the message.
