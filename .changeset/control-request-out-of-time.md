---
'@robota-sdk/agent-local-host': patch
'@robota-sdk/agent-cli': patch
---

A supervised session that was too busy to read a control request which had arrived in time answers it instead of hanging up, and a client reads a reply that has arrived before it gives up on it. On Windows, where a pipe is looked at every 10 ms, what arrived since the last look can still be missed. `session list --format json` marks a session whose control did not answer in time with `timedOut: true`; its control still reads `unavailable`.
