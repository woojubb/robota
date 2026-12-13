---
'@robota-sdk/agent-provider': minor
---

The OpenAI-compatible base exports `TOpenAICompatibleExtraBody`, `TOpenAICompatibleExtraBodyValue` and `parseExtraBody`, and providers built on it accept `extraBody` and `parallelToolCalls`. `TOpenAIExtraBody` and `TOpenAIExtraBodyValue` are removed from `./openai`; use the base types.
