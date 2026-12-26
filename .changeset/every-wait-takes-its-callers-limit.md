---
'@robota-sdk/agent-cli': patch
'@robota-sdk/agent-local-host': patch
---

On Windows a request to a background session waits for a free control pipe until its caller's deadline, and a session that is there but offers none in time is out of time instead of unavailable, in a listing too. Without a deadline the wait has its two seconds as before.

The search for a workspace's daemon (`proveWorkspaceDaemon`) is the exception: it waits for a free pipe as long as the whole search may take, five seconds by default, and then ends as timed out. It gave up after two seconds and reported an unproven registration.

An API request to the loopback GUI server is no longer cut off when its handler takes more than ten seconds: the limit on a silent client ends with the body. `startLoopbackGuiServer` takes that limit as `bodyTimeoutMs`.

A failed runtime start waits for the end of the process it killed until the caller's deadline when that is later than its two seconds, and a broker start looks at an endpoint left behind for as long as `requestTimeoutMs` says.
