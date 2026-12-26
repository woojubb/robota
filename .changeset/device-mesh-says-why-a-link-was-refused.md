---
'@robota-sdk/agent-cli': patch
---

The device mesh says why an attempt to link a device was refused, no longer only when a relay is needed: a failed handshake, a connection that ran out of time and a device revoked while it was being linked are said too. Each kind of refusal is said once per device until that device links, so a device that keeps trying does not repeat itself.

A device mesh that could not start closes what it had started before it says so. It waits for the TURN relay this device runs to be closed, so another session can open the mesh on the same port at once.

When a linked device stops reading, the mesh names it and explains why it disconnected. A message or file interrupted by that disconnection reports the same reason. Replacing a link or closing it normally stays quiet.
