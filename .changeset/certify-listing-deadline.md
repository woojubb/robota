---
'@robota-sdk/agent-local-host': patch
---

Certifying a started runtime lists it under the caller's deadline, so a launch that was given one is no longer refused when that runtime takes more than two seconds to answer its first status request.
