---
'@robota-sdk/agent-core': minor
'@robota-sdk/agent-provider': minor
---

The model metadata registry is deleted. A context window is stated by the profile (`options.models`) or declared by the provider that serves the model, and is never guessed or defaulted. Removed from `@robota-sdk/agent-core`: `registerModelMetadata`, `clearRegisteredModelMetadata`, `findModelDefinition`, `getModelContextWindow`, `getModelMaxOutput`, `getModelName`, `DEFAULT_CONTEXT_WINDOW`, `DEFAULT_MAX_OUTPUT` and `IModelDefinition`; `formatTokenCount` stays. `@robota-sdk/agent-provider/anthropic` no longer registers Claude models at import or construction, and `CLAUDE_MODELS` and `registerClaudeModels` are gone; limits come from the provider's own model table.
