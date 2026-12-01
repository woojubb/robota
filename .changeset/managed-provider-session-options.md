---
'@robota-sdk/agent-framework': patch
'@robota-sdk/agent-ui-terminal': patch
---

The headless channel and the terminal UI accept a managed-run provider together with the durable execution journal its turns are recorded in and the model-step helper provider for its side requests, and pass both to the session they build, as the served runtime host already did. A host can now run a managed provider in print mode and in the interactive terminal.
