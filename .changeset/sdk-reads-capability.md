---
'@robota-sdk/agent-core': minor
'@robota-sdk/agent-session': minor
'@robota-sdk/agent-framework': minor
'@robota-sdk/agent-product': minor
'@robota-sdk/agent-roundtable-robota': patch
---

Every layer asks the provider's capability statement instead of probing its kind. The SDK packages no longer raise `ManagedRunUnavailableError` or `ManagedHelperProviderError`; they remain exported only for packages still built against published pins. A refusal is the `ExecutionCapabilityError` that names the capability and the use (`modelRequests` for a helper, subagent, fallback model, title, model-backed hook or pre-built session; `compaction`; `reconfiguration`; `requestOptions`). The managed option rules (`assertManagedOptions`, `TManagedOptionRule`, `TManagedOptionTable`) are exported so a host holds its own table. The Session keeps a table over its per-turn run options and refuses by the option's own name (`ephemeralSystemContext`, `peerTurn`, `toolChoice`, `traceContext`) before the core is reached. A provider without compaction gets a tracker with the trigger off, and a numeric auto-compact threshold for it is refused. A provider or model change the provider's reconfiguration does not allow is refused with the reason and the conversation continues, where it used to end the live continuation without a word; `applyModelOptions` refuses effort, temperature and output limits by `requestOptions`. The interactive session closes a provider the Session refused. `getExecutionCapabilities()` joins the command session identity port, and `/model` and `/provider switch|edit` read it, so a refused change persists nothing. The roundtable adapter refuses a provider without `requestOptions` as an unmetered caller.
