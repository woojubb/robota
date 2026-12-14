---
'@robota-sdk/agent-provider': minor
---

Stop registering model prices at construction: `registerAnthropicModelPrices`, `registerOpenAIModelPrices` and `registerGeminiModelPrices` are removed, and creating a provider or a provider definition no longer shares prices with other instances. Each adapter prices from its own table or the rows its profile states.
