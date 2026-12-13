---
'@robota-sdk/agent-provider': minor
---

`./openrouter` is OpenRouter's own provider and reads its charge. An `openai` provider pointed at OpenRouter's URL no longer reads a charge. OpenRouter calls are recorded under provider id `openrouter`, and the provider refuses `durableOperations` and native web search. DeepSeek on a custom base URL, and a test client with no readable base URL, states unknown cost. `createOpenRouterProviderDefinition` is no longer exported from `./builtin`; use `./openrouter`.
