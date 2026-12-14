---
'@robota-sdk/agent-session': minor
'@robota-sdk/agent-framework': minor
'@robota-sdk/agent-subagent-runner': minor
'@robota-sdk/agent-roundtable-robota': minor
---

The neutral layers name no model and invent no provider. `ISessionOptions.model` is required (and so is `SessionHostOptions.model` of `agent-roundtable-robota`, which is derived from it): a `Session` built without one throws instead of sending a Claude model name to whichever provider it holds. The settings loader resolves no provider when no profile is current and no model when the profile names none (`IResolvedConfig.provider` and its `model` are optional), and `createSession`, `createQuery` and the runtimes built on them fail by name when neither the `model` option nor the settings name one. `createProgrammaticAgent` and `createInteractiveRuntime` gain a `model` option, and the scripted test harness names its own scripted model.

Short model names in an agent definition are injected, not built in. `createSubagentSession` loses its Anthropic `sonnet`/`haiku`/`opus` table and resolves a definition's model through the new `modelAliases` option, a map keyed by provider name (`TModelAliases`) threaded through session assembly, the agent tool's dependencies and `ISubagentWorkerComposition` of `agent-subagent-runner`. A name the map defines only for other providers is refused by name, and with no map a name is sent as written. `IInProcessSubagentRunnerDeps` gains a required `model`: the model the parent session runs on, which child-process subagents are started with.
