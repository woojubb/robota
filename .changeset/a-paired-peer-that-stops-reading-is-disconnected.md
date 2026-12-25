---
'@robota-sdk/agent-transport': patch
---

A peer paired over WebRTC that stays connected and stops reading is disconnected, as it already was without pairing and over a WebSocket. `WebRtcTransport` handed the pairing gate a channel without its `bufferedAmount`, so nothing sent to a paired peer had a backpressure budget and the host held frames without bound. Above 8 MiB unwritten, or two minutes without draining, the host now gets `onDeliveryError` and then `onDropped`. A peer allowed to reconnect gets the frames still kept for it, or a `resume_gap` when it is further behind than that and has to load the history again.

`ResumeBuffer` counts its default 4 MiB in bytes, not in characters, so replaying a full buffer stays within that budget for text in any language.
