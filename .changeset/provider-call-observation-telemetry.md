---
'@robota-sdk/agent-telemetry-otel': patch
---

The run observer reads the provider call through agent-core's `readProviderCallObservation`, so a billed call recorded through `createOtelTracing` carries `agent.provider.cost.usd.billed` and `agent.cost.provenance`.
