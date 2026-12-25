---
'@robota-sdk/agent-cli': patch
---

On Windows `secure enable` says that secure conversations are unavailable there, as every other command already did, instead of asking for a workspace-root adapter. `secure migrate` and `secure compact` say the same where secure mode is already on: they went ahead, and a migration stopped short with the blame on the state folder. Creating and checking a keyring and `secure disable` work as before.

On a platform other than macOS, Linux and Windows, a start with secure mode on is refused with the same words, except for the `secure` commands. `secure enable` already refused there.
