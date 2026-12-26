---
'@robota-sdk/agent-cli': patch
'@robota-sdk/agent-local-host': patch
---

A secure runtime writes the reason it refused to start before exiting, and reports a failed exchange to its launcher before closing the pair. The reason could previously be lost if the launcher saw the close first or the process exited with the message still queued.
