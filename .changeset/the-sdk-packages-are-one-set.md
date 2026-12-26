---
'@robota-sdk/agent-core': major
---

The SDK packages are one set: they carry one version, and each names the others it needs as a regular dependency at exactly that version, so installing one brings the packages it was built and tested with. Give every `@robota-sdk` SDK package in an application the same version and save it exactly; a minor may remove something.

The number is this high because it is the first one that no range in an already published SDK package accepts, not because something was removed to earn a major. `agent-core`, `agent-keyring`, `agent-remote-pairing` and `agent-session` are installed with the packages that had them as peers.
