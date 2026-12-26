---
'@robota-sdk/agent-tools': patch
'@robota-sdk/agent-product': patch
---

`createDefaultTools` and `createCodingPack` take `grepDeadlineMs`, how long one `Grep` search may run before it fails with a timeout. It is the `deadlineMs` of `createGrepTool`, which a host that lets either of them build its tools could not set. Without it a search has two seconds as before.
