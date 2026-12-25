---
'@robota-sdk/agent-remote-pairing': patch
---

A device handshake takes what `fetchLatestLists` answers its abort with. The lookup was aborted at its time limit and given up in the same step, so lists it had already read were ignored and a peer they revoke could be admitted.
