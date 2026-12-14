---
'@robota-sdk/agent-provider': patch
---

The Gemma provider runs on the shared OpenAI-compatible provider class, so a completed Gemma reply names the answering model. The shared provider spec gains an optional `replyProjection`, whose types `IOpenAICompatibleReplyProjection`, `IOpenAICompatibleReplyProjectionCall` and `IOpenAICompatibleReplyProjector` are exported from the OpenAI-compatible base: it projects text-form reasoning and tool calls into proper messages after the charge and raw-payload observers, leaving usage and the provider request id as the wire gave them.
