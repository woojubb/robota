---
'@robota-sdk/agent-transport': minor
---

`createWsTransport` takes a required `pendingBytes`, which returns the `bufferedAmount` of the socket its caller owns. The adapter had no way to see what that socket still held, so a client that stayed connected and stopped reading had no backpressure budget. Above 8 MiB unwritten, or when a message finds the socket not drained for two minutes, the adapter now stops sending and calls `onDeliveryError` once, where the caller closes the socket. Add `pendingBytes: () => socket.bufferedAmount` to each call.
