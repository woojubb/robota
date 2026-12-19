---
'@robota-sdk/agent-provider': minor
---

`VercelAIGatewayProvider` and its provider definition take `routing`: `only` lists the companies a call may be sent to, with no fallback to another, and `zeroDataRetention` asks for ones that keep nothing of it. Without it the service chooses, as before. `reasoning: { enabled: false }` has a model answer without thinking first, since what it thinks counts against the output a call allows.
