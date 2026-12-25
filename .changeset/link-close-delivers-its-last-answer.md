---
'@robota-sdk/agent-transport': patch
---

An owner link the runtime ends on a socket now stays open until its client closes it, or the flush grace passes, instead of being destroyed as soon as the queue is written. A client that was writing at that moment could have the connection reset, lose the last answer and never see the link end. The desk still hears `closed` once the queue is written, and whatever arrives after the runtime ended the link is dropped.
