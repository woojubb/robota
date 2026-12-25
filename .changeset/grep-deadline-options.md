---
'@robota-sdk/agent-tools': patch
---

`createGrepTool` takes `deadlineMs`, how long a search may run before it fails with a timeout, and `timers`, where that deadline runs. Without them a search still has two seconds on the global timers.
