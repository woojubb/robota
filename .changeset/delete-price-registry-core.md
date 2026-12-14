---
'@robota-sdk/agent-core': minor
---

Remove the process-wide model price registry. `registerModelPrices`, `clearRegisteredModelPrices`, `lookupModelPrice`, `calculateModelCost`, `IModelPriceDefinition` and `IPromptCacheUsage` are no longer exported; a provider states its calls' costs from its own price tables. `IModelPrice` and `IModelRates` stay as the price value types.
