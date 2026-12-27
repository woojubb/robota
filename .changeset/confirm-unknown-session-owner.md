---
'@robota-sdk/agent-cli': patch
---

If another machine takes a session after the initial check, `session release` leaves its marker in place and explains how to confirm a release. Even with `--force`, the CLI must first ask before removing a marker whose owner it cannot check.
