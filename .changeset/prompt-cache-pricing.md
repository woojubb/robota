---
'@robota-sdk/agent-core': patch
'@robota-sdk/agent-provider': patch
'@robota-sdk/agent-session': patch
'@robota-sdk/agent-interface': patch
'@robota-sdk/agent-framework': patch
'@robota-sdk/agent-session-analytics': patch
---

Costs now price prompt-cache reads and writes at the rates each provider registers, and a part of the prompt with no declared cache rate bills at the input rate. Usage carries the cache write count beside the read count through the provider call, the session observation and the persisted trace. Gemini usage now counts thinking tokens as output, so those calls are priced instead of rejected, and reports cached prompt tokens as cache reads. These packages ship together.
