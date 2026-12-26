---
'@robota-sdk/agent-core': minor
---

A provider `timeout` setting means one thing for the idle bound of a model call and for a provider that `createProviderFromConfig` builds, which may hand it to the timer of its own client:

- A number that is not positive, `NaN` or `Infinity` sets no bound. The provider is built without a `timeout`, so its client keeps its own default. Zero or a negative number used to end every request at once where the provider handed it to its client.
- A number above 2147483647 is read as the longest a timer holds, about 24 days. It used to end every model call after one millisecond.
- A fraction is rounded up to the next millisecond.

A provider that a host constructs itself gets the number it is given.

An HTTP hook whose `timeout` in seconds did not multiply to a whole number, such as 2.01, no longer fails before its request is sent on Node.js. The time is rounded up to the next millisecond.
