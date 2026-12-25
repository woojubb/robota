---
'@robota-sdk/agent-transport': patch
---

`TurnServer` tells what became of each datagram. The new `onDatagram` option is called once per datagram with `answered`, `relayed` or the reason it was dropped, such as `no-permission`, `byte-quota` or `source-rate`, so a relay that carries nothing can be told from one that nothing reaches. An observer that throws is reported to `onError` and stops nothing.
