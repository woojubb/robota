---
'@robota-sdk/agent-provider': minor
---

A provider that is made with a `timeout` refuses one that is not a whole number of milliseconds from 1 to 2147483647, with a `ConfigurationError` that names it, also when it is given a client or an executor: `AnthropicProvider`, `OpenAIProvider`, `createManagedOpenAIProvider`, and `OpenAICompatibleProvider` with the providers on it (DeepSeek, Gemma, Groq, OpenRouter, Qwen, Vercel AI Gateway). A negative number, `Infinity` and a number above the longest used to end every request at once, and zero and `NaN` did on all but `AnthropicProvider` and `OpenAIProvider`. Leave the option out for the client's own default.

A `timeout` that a person wrote in the settings is not refused: `createProviderFromConfig` reads it before the provider is built.
