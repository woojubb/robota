---
'@robota-sdk/agent-cli': patch
---

`HostedOrganizationControl` takes `scheduler`, which drives its sweeps, the time a provider gets and every limit of an action, and the limits of the gateway in front of it. Without one they run on Node's timers, as before.
