---
'@robota-sdk/agent-plugin': minor
'@robota-sdk/agent-core': minor
---

Remove `LimitsPlugin`, the blended-rate helper `estimateBlendedCostPer1000` and `PluginCategory.LIMITS`. A plugin's hooks are advisory and cannot refuse work, so spend is admitted where a call is recorded in the execution journal instead.
