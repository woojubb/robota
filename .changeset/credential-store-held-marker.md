---
'@robota-sdk/agent-cli': patch
---

The credential backend, host and device identities, and device mesh keep their lock while their process is paused. The next writer can take a local marker as soon as its owner exits. A waiter that runs out of time leaves the holder alone.
