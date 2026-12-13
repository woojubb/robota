---
'@robota-sdk/agent-provider': minor
---

`./groq` is Groq's own provider, with its on-demand list price for `openai/gpt-oss-20b` verified in a dated table and estimated by core's estimate function. An `openai` provider pointed at Groq's URL no longer estimates, vetoes or normalizes stream usage. Another Groq model is unknown but its nested stream usage is still counted. `createDefaultProviderDefinitions()` appends `groq`, which names no default model.
