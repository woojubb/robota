---
'@robota-sdk/agent-core': patch
'@robota-sdk/agent-framework': patch
---

Core adds the settled-call value kit (`readCallUsage`, `foldCosts`, `estimateCallCost`, the token-count and micro-USD checks, and the telemetry label and ID checks), and a provider call whose total or cache counts disagree with its parts is now `partial` on the completion event as it already was on the committed message. The framework no longer sums a stored session cost that is negative or not finite.
