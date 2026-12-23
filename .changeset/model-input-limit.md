---
'@robota-sdk/agent-core': patch
---

`IModelLimits` can state `maxInput`, the most input a model accepts, and a run is planned against it where it is less than the context window, so automatic compaction and the capacity stop act before the model refuses a request. A profile's `options.models` entry takes `maxInput` too. `IModelEffortCapability.defaultEffort` is optional: a model whose vendor names no default still applies the effort you choose, and `auto` resolves to `model-default` with no effort named.
