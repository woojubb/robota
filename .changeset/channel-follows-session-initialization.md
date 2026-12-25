---
'@robota-sdk/agent-ui-terminal': patch
---

`TuiInteractionChannel` follows the initialization of its session instead of asking every 200 ms whether it is done: a restored transcript shows as soon as it is there, a failure is reported at once with its reason, and a slow start is no longer reported as a timeout after 15 seconds. `whenSessionReady()` settles with it.
