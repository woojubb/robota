---
'@robota-sdk/agent-local-host': minor
'@robota-sdk/agent-cli': patch
---

The workspace-root broker releases a checkpoint writer when its client disconnects, even if the process id is reused. The synchronous client now uses `holdWriter` on a dedicated connection in place of a one-shot `acquireWriter` request. If the CLI reports that an older broker cannot hold checkpoint writers, end the process started with `--internal-root-broker` and rerun the command.
