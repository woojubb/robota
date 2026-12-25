---
'@robota-sdk/agent-ui-terminal': patch
---

Reload the keybindings file in the order its changes were reported, so an older read cannot replace a newer one, and publish a snapshot only when the file changed. `createNodeKeybindingsSource` takes an optional `watchDirectory` and returns a source with an awaitable `reload()`.
