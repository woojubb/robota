---
'@robota-sdk/agent-provider': minor
'@robota-sdk/agent-core': patch
---

`./vercel-ai-gateway` is the Vercel AI Gateway's own provider and reads its generation receipts. An `openai` provider pointed at the gateway's URL no longer requests receipts. Calls are recorded under provider id `vercel-ai-gateway`, and the provider refuses `durableOperations` and native web search. `createDefaultProviderDefinitions()` appends `vercel-ai-gateway`, which names no default model. `IChatOptions.onInferenceComplete` is removed: the receipt lookup counts toward the provider's idle window.
