---
'@robota-sdk/agent-ui-terminal': patch
---

`/rename` stays on the screen. In a session that already had a name, the terminal put the old one back in the prompt line and the window title right after the rename, although the session had the new one. The terminal now reads the name from its session instead of keeping copies of it.
