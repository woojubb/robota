---
'@robota-sdk/agent-cli': minor
---

On macOS, the terminal and the background runtime now refuse every debugger attach while secure conversations are on, so another program of your account can no longer read the open keys from their memory with `lldb -p`. To debug one of those processes, start it with `ROBOTA_ALLOW_DEBUGGER_ATTACH=1`: it can then be attached to, and for that reason it refuses to open the keys, saying so and naming the variable (unlock again by starting it without the variable). Print mode, `acp`, `mcp serve` over stdio and commands are unchanged, and so are plain (non-secure) conversations.
