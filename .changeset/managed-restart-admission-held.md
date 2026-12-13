---
'@robota-sdk/agent-session': patch
---

A refused native restart now says which check failed. A turn cancelled before it reaches the native process no longer loses a verified restart position, and a restart position that cannot be saved is written to the session log.
