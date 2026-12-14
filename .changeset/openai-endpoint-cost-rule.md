---
'@robota-sdk/agent-provider': minor
'@robota-sdk/agent-core': patch
---

An `openai` provider pointed at any endpoint other than OpenAI's states the cost as unknown instead of applying OpenAI's list price, and its effort table and vendor-default answers apply only on OpenAI's endpoint. The structured-output provenance reasons name the endpoint rule.
