---
'@robota-sdk/agent-cli': patch
---

The device mesh says which device could not be linked and why, no longer only when a relay is needed: a failed handshake, a connection that ran out of time and a revoked device are said too. Each kind of refusal is said once per device until that device links, so a device that keeps trying does not repeat itself.

A device mesh that could not start closes what it had started before it says so. It waits for the TURN relay this device runs to be closed, so another session can open the mesh on the same port at once.
