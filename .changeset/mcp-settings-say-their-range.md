---
'@robota-sdk/agent-cli': minor
---

Set `mcp.callTimeoutMs` to a whole number of milliseconds from 1 to 2147483647. The same range applies to `mcp.autoBackgroundMs`, which also accepts 0 to disable background handoff. A call limit of 0 or a value above the timer maximum could end a call immediately. At startup the CLI now reports the file with the invalid value and ignores that file's entire `mcp` object.
