---
'@robota-sdk/agent-core': minor
'@robota-sdk/agent-session': patch
'@robota-sdk/agent-framework': patch
---

A provider states what it lets the host do in one place. `executionCapabilities(provider)` answers `IExecutionCapabilities` (model requests, request options, reply streaming, compaction, reconfiguration, parked approvals, and `continuation`: `history`, `none`, `live` or `restartable`); `isExecutionCapabilities` recognises it after it crosses the wire; `requireCapability` and `modelStepProvider` refuse with the new `ExecutionCapabilityError`, which names the capability and the use. `ManagedProtocolError` and `ManagedTurnRefusedError` join it as execution control errors, so a refusal raised inside a tool body ends the run instead of becoming a tool failure. A managed run refuses each run option, agent setting and default-model setting its provider cannot honour by the option's own name, from option tables that must list every key. `IModelStepProvider` and `TDiscriminatedExecutionProvider` are removed; the provider slot is `TExecutionProvider`. A session no longer hands a managed provider a reply-streaming callback it cannot feed.
