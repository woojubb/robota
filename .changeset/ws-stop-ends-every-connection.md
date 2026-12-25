---
'@robota-sdk/agent-transport': patch
---

`WsTransport.stop()` settles although a connection to it never became a WebSocket: once every client has closed, or was cut at the deadline, what is left is cut too. Before, one that connected and said nothing held it up without end. Attached clients are closed as before.
