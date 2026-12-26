---
'@robota-sdk/agent-tools': patch
---

`createGrepTool` takes `deadlineMs`, how many milliseconds a search may spend reading and matching files before it fails with a timeout, and `timers`, where that deadline runs. Without them a search still has two seconds on the global timers. Listing the files comes before the deadline and is not counted. A `deadlineMs` that is no whole number from 1 to 2147483647 is refused when the tool is made.
