---
'@robota-sdk/agent-transport': patch
---

`DiscoveringMeshRelay.close()`, and so the relay `startLanMeshRelay` returns, gives a promise that settles once this device's signaling endpoint has closed and its port is free. A caller that does not wait sees no change.
