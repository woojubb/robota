---
'@robota-sdk/agent-tools': patch
'@robota-sdk/agent-product': patch
---

`createDefaultTools` and `createCodingPack` take `grepDeadlineMs`, how many milliseconds one `Grep` search may spend reading and matching files before it fails with a timeout. It is the `deadlineMs` of `createGrepTool`, which a host that lets either of them build its tools could not set. Without it a search has two seconds as before. A value that is no whole number from 1 to 2147483647 is refused by that name when the tools are made, also when a sandbox withholds `Grep`.
