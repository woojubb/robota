---
'@robota-sdk/agent-framework': minor
'@robota-sdk/agent-session': minor
'@robota-sdk/agent-product': minor
'@robota-sdk/agent-cli': patch
---

Effort is read from the serving provider when asked. `Session` and the framework's `ICommandSessionModel` expose `getModelEffortCapability()`, the effort levels the provider declares for the active model. `/effort` reads that capability and the session's selection when it runs, so its choices follow `/model`, a level the model lacks is refused with the supported list, and a model with no effort entry reports that it has no effort levels. `createEffortCommandModule()` takes no capability.

`@robota-sdk/agent-framework` removes `resolveModelEffort`, `IModelEffortResolution`, `IModelEffortInputs`, `TEffortDisposition`, `TEffortSource`, `ICommandEffortAdapter` and `ICommandHostAdapters.effort`. The headless runner and channel option `effortResolution` becomes `reportEffort`, which reports the session's effort resolved by its provider. The CLI folds its own effort sources and no longer imports the framework resolver.
