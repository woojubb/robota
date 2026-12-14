---
'@robota-sdk/agent-session': minor
---

`ISessionOptions.onProviderCall` hands the host each settled provider call as the `TProviderCallObservation` agent-core's reader rebuilds from the run's event; a call ID that is not a UUID still reaches it. The session no longer re-emits `provider_call_completed` on its event bus. Removed: the `IProviderCallTraceObservation` export.
