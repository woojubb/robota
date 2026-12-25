---
'@robota-sdk/agent-cli': patch
---

The composition code of `/devices` can give the source that draws the recovery phrase of a new identity. The product gives none, so `/devices init` still draws 256 random bits for each phrase, and no command, setting, file or environment variable reaches the source.
