---
'@robota-sdk/agent-product': minor
---

`/permissions remove <scope> <allow|deny|ask> <rule>` deletes one permission rule from the settings file that declares it, for sessions that start afterwards. A rule could so far be deleted only by a surface of its own accord or by editing the file, so nothing that refuses a command, such as an organization's `blockedCommands`, applied to it. The command stays user-only: the model cannot run it.
