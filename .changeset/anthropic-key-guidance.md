---
'@robota-sdk/agent-provider': minor
---

The Anthropic provider rejects subscription tokens supplied as API keys before sending a request. Use a Console API key for the provider or sign in directly with Claude Code for subscription use. Hosts can check the same credential requirement through `@robota-sdk/agent-provider/anthropic/credentials` without loading the optional vendor SDK.
