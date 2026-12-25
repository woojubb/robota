---
'@robota-sdk/agent-core': patch
'@robota-sdk/agent-tools': patch
---

On Windows a path is recognised as inside its root when one of them is written with an 8.3 short name. `Write` and `Edit` accept a file whose path names the working directory another way, through a link or by a short name, as `Read` does; links below the working directory are refused as before.
