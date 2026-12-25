---
'@robota-sdk/agent-cli': patch
---

A language change from the Settings screen always runs `/language`, so an organization's `blockedCommands` and a host's remote-command policy always apply to it. While a served session was still starting, the screen wrote the settings file itself instead, past both.
