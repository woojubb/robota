---
'@robota-sdk/agent-local-host': patch
---

A workspace-root broker start can name the shared directory its broker lives in and receive the sweep of left-over directories it begins. On Windows, a broker that closes also ends the connections it accepted while closing, so its pipe name is free when it reports that it closed. `SyncWorkspaceRootBrokerClient` no longer accepts a `stop` request, whose end it cannot await.
