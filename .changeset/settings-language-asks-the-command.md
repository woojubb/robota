---
'@robota-sdk/agent-cli': patch
---

A language change from the Settings screen is written only by `/language`, so an organization's `blockedCommands` and a host's remote-command policy always apply to it. While a served session was still starting, the screen wrote the settings file itself, past both. It now answers that the session has to start first.
