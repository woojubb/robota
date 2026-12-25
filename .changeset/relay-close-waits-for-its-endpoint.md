---
'@robota-sdk/agent-transport': patch
---

`DiscoveringMeshRelay.close()`, and so the relay `startLanMeshRelay` returns, gives a promise that settles once this device's signaling endpoint has closed and its port is free. A caller that does not wait sees no change. Closing also ends connections that never became a WebSocket, so a host that connects and says nothing cannot hold it up.
