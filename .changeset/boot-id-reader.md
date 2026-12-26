---
'@robota-sdk/agent-core': minor
---

`readBootId` takes an optional second argument that runs `sysctl` on macOS, as `readDarwinStartTime` already takes one for `ps`. Left out, it reads as before, with the same one second bound.
