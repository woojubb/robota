---
'@robota-sdk/agent-core': minor
'@robota-sdk/agent-provider': minor
---

A provider definition's model catalog is a plain list of models it can name without asking its service, each with an id, a display name and an optional lifecycle. `IProviderModelCatalog`, `TProviderModelCatalogStatus` and the entry fields for aliases, context window, capabilities, verification date and source URL are removed; the model tables keep those facts. The OpenAI, OpenRouter, Groq and Vercel AI Gateway definitions declare no catalog and a picker offers the profile's own model.
