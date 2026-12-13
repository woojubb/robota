---
'@robota-sdk/agent-provider': minor
'@robota-sdk/agent-core': patch
---

`./vercel-ai-gateway` is the Vercel AI Gateway's own provider and records the charge the gateway states in each reply's usage (bring-your-own-key calls stay unknown). An `openai` provider pointed at the gateway's URL records no charge. Calls are recorded under provider id `vercel-ai-gateway`, and the provider refuses `durableOperations` and native web search. `createDefaultProviderDefinitions()` appends `vercel-ai-gateway`, which names no default model. `IChatOptions.onInferenceComplete` is removed.
