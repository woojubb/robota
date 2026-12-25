---
'@robota-sdk/agent-cli': patch
---

Removing a permission rule in the Settings screen is now bounded by what bounds `/permissions`. It ran past an organization's `"blockedCommands": ["permissions"]` and past a host's remote-command policy, so a `deny` rule could be deleted where the command was refused. The screen now runs `/permissions remove`, keeps the rule when that is refused, and shows why. Like a change of the permission mode, it is refused while a turn is running.
