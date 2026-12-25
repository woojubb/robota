---
'@robota-sdk/agent-cli': patch
---

On Windows `session attach`, `--attach` and `session release` ask their question on the console. Before, they were cancelled without asking, so a background session could not be attached to there.
