---
'@robota-sdk/agent-transport': minor
---

A time limit that no timer can hold is refused where it is given, with a `ConfigurationError` that names the option. A limit is a whole number of milliseconds from 1 to 2147483647; pass the longest for "no limit of mine", or leave the option out for its default. Zero, a negative number, `NaN`, `Infinity` and a number above the longest used to end the wait at once; for the lookups of the device mesh, some of them and a fraction threw once a lookup began.

- On an owner link: `timeoutMs` of `openOwnerLink`, `openSpawnerLink`, `openSelectedOwnerLink`, `openSelectedSpawnerLink` and `completeSpawnerPair`; `handshakeTimeoutMs` and `closeFlushTimeoutMs` of `serveRuntimeLink`.
- On a file transfer: `idleMs` and `decisionMs`. A refused limit rejects; it is not an outcome of the transfer.
- On the device mesh: `connectTimeoutMs` and `handshakeTimeoutMs` of `DeviceMeshNode` and the `timeoutMs` of its `connect`; `connectTimeoutMs` of an enrollment; `probeTimeoutMs`, `sourceTimeoutMs`, `admissionTimeoutMs` and a source's own `timeoutMs` in `DiscoveringMeshRelay`; `lookupTimeoutMs` of `MeshDht` and `MeshMdns`, and `answerGraceMs`.
- `maxPublishJitterMs` of `MeshDht` and `minAnswerIntervalMs` of `MeshMdns` are delays: zero still means none.

`createOutboundDelivery` and `createPendingStallClock` refuse a budget that is `NaN` or below zero. `NaN` used to leave a connection without that budget. `Infinity` is still no budget.
