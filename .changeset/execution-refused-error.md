---
'@robota-sdk/agent-core': patch
'@robota-sdk/agent-roundtable-robota': patch
---

A host can refuse the boundary a journal record announces by rejecting its model-request or tool-effect-start write with the new `ExecutionRefusedError`; the run ends with that error instead of a persistence failure. Roundtable budget, model-call-limit and unbounded-call rejections now reach the run as refusals that carry their code.
