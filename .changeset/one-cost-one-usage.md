---
'@robota-sdk/agent-interface': minor
'@robota-sdk/agent-framework': minor
'@robota-sdk/agent-session-analytics': minor
'@robota-sdk/agent-telemetry-otel': minor
'@robota-sdk/agent-product': minor
'@robota-sdk/agent-core': patch
'@robota-sdk/agent-transport': patch
'@robota-sdk/agent-ui-terminal': patch
'@robota-sdk/agent-ui-web': patch
---

A cost and a call's usage are each one value in the record contracts. `TUsageCost` (a status of `billed`, `estimated` or `unknown`, the amount in whole micro-USD, and how many parts were left unpriced) replaces `costStatus` and `costUsd` on `IUsageSnapshot` and `IUsageModelShare`, and `costUsd`, `costStatus`, `costExact` and `unpricedTurns` on the per-source report and the personal-usage totals and dimensions. `IProviderCallTraceEntry` carries `usage` (`TUsageCallUsage`) and `cost` in place of `usageProvenance`, the token counts, `billedCostUsd` and `estimatedCostUsd`. A turn's cost is the fold of its calls' costs: the sum of the priced calls with the number left out, no longer withheld when one call is unpriced, and `billed` when every priced call was billed. `ISessionUsageRecord` carries `cost`, and `/cost` returns it as `data.cost`. The analytics reducers read every stored cost and usage through core's readers, so a malformed stored cost is an unknown one in each of them, and they print the status beside the amount. Provider-call spans carry `agent.cost.status` and the billed or estimated amount, the same live and stored, in place of `agent.cost.provenance`. The personal-usage dashboard no longer shows a sub-cent total as zero. Core's `readCallUsage` never upgrades a stored value that says `partial`.
