---
'@robota-sdk/agent-core': minor
---

Remove names kept only for compatibility: the `MODEL_PRICES` export (read a price with `lookupModelPrice`), `ITokenUsageWithCacheRead` (use `ITokenUsageWithPromptCache`, which declares both cache counts), the catalog entry's `costPerInputToken` and `costPerOutputToken` (providers contribute rates through `registerModelPrices`), and `IRemoteExecutorConfig`.
