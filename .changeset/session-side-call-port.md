---
'@robota-sdk/agent-session': minor
---

A session makes requests beside its turns through one port. Added: `Session.sideCall(purpose, request)`, whose observations reach `onProviderCall` like a round's. A compaction's summary request is now an observed side call (`compaction`), and `CompactionOrchestrator` requires a `sideCall` option. Changed: `IPermissionClassifier.classify(call, signal)` is now `classify(call, sideCall, signal)`, so a classifier holds no provider and its verdict requests are observed; `AutoModeGate` takes the port as its second constructor argument and `IPermissionEnforcerOptions` gains `sideCall`, required with a classifier.
