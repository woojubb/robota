---
'@robota-sdk/agent-remote-pairing': patch
---

The controller `startDeviceHandshake` returns has `idle()`: a promise that resolves once every frame fed so far has been handled to its end. `result` can settle, on a timeout or a malformed frame, while an earlier frame is still being worked on; `idle()` says when that work is over.
