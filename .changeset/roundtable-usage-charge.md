---
'@robota-sdk/agent-roundtable': minor
---

A usage report can carry `charge`, the amount its reporter attests the call was charged. It is stored on the settled record and validated on load, and `PricePolicy.cost` decides whether it is the call's stored cost.
