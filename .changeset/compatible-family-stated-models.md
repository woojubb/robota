---
'@robota-sdk/agent-provider': patch
---

The Vercel AI Gateway, OpenRouter and Groq definitions pass the model facts a profile states in `options.models` to the provider they build, as the other built-in definitions do, so a gateway model gets the context window its profile states.
