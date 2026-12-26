---
'@robota-sdk/agent-core': patch
---

A provider `timeout` setting above 2147483647 milliseconds no longer ends every model call after one millisecond. It is read as the longest a timer holds, about 24 days: by the idle bound of a call, as it already was for a managed run, and by `createProviderFromConfig`, which hands it to the provider for the timer of its own client. A provider that a host constructs itself gets the number it is given.

An HTTP hook whose `timeout` is not a whole number of milliseconds, such as 2.01 seconds, no longer fails before its request is sent on Node.js. The time is rounded up to the next millisecond.
