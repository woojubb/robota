---
'@robota-sdk/agent-app': patch
---

When the desktop app connects to a remote runtime, opening the session may take five seconds in all. The limit used to start again with every byte that arrived, so a gateway that answered a little at a time could keep the app waiting; the app now says that the connection was refused, and you can reconnect. A connection that opens in time is not cut by this limit.
