---
'@robota-sdk/agent-transport': patch
---

The device mesh reports why a connection failed. A direct connection that found a path to the peer and then failed on it is refused with the `MeshLinkEndedError` that says so, no longer with a `MeshRelayNeededError` that asks for a relay; `IRtcPeerDiagnostics.pathFound` tells the two apart. `DeviceMeshNode.connect(deviceId)` without a `timeoutMs` rejects with the reason of the attempt under way instead of "peer device did not connect in time": it waits for that attempt to end, for at most one attempt's time more. A `timeoutMs` you pass is kept as it is.
