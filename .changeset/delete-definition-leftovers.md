---
'@robota-sdk/agent-core': minor
'@robota-sdk/agent-provider': minor
---

Remove provider-definition fields nothing in the SDK reads: `costPerTokenUsd` and `allowedModels` on `IProviderDefinition`, with the per-provider cost literals. Remove `DEFAULT_ROLE_MODELS` from `@robota-sdk/agent-provider/builtin`; a host that routes subagents by role passes its own map as `roleModels`.
