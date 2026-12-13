---
'@robota-sdk/agent-core': patch
'@robota-sdk/agent-framework': patch
---

Core adds the settled-call value kit (`readCallUsage`, `foldCosts`, `estimateCallCost`, the token-count and micro-USD checks, and the telemetry label and ID checks). A provider call whose total or cache counts disagree with its parts is now `partial` wherever core reads its usage, instead of losing its counts on the completion event or silently dropping its cache counts. The framework no longer sums a stored session cost that is negative or not finite.
