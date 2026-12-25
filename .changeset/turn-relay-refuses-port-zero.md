---
'@robota-sdk/agent-transport': patch
---

A client of `TurnServer` can no longer end the process that runs it. Data for port 0 of a peer, in a Send indication or on a channel bound to it, threw out of the socket's event handler; so did a datagram of more than 65,488 bytes from a permitted address. A ChannelBind to port 0 is now answered 400, a Send indication to port 0 is dropped as `malformed`, and data from a peer that would not fit in one UDP datagram once framed for the client is dropped as `too-large`, on a channel too.

A send towards a peer that fails is reported to `onError`, as one towards a client already was.
