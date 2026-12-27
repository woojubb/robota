---
'@robota-sdk/agent-tools': minor
'@robota-sdk/agent-session': minor
'@robota-sdk/agent-framework': minor
---

Give confined shell commands and goal checks a private `TMPDIR` per session and remove it at shutdown. Linux keeps literal `/tmp` writes on a private mount per command. On macOS, use `"$TMPDIR"` instead of a shared folder. An explicit write grant can still name a shared folder. Hidden paths stay protected against reads, writes, moves and replacement.
