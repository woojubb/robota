---
'@robota-sdk/agent-core': patch
---

A provider `timeout` above 2147483647 milliseconds no longer ends every model call after one millisecond. It is held for as long as a timer can hold it, about 24 days, as it already was for a managed run.

An HTTP hook whose `timeout` is not a whole number of milliseconds, such as 2.01 seconds, no longer fails before its request is sent on Node.js. The time is rounded up to the next millisecond.
