---
'@robota-sdk/agent-core': patch
'@robota-sdk/agent-framework': patch
'@robota-sdk/agent-interface': patch
'@robota-sdk/agent-provider': patch
'@robota-sdk/agent-session': patch
'@robota-sdk/agent-session-analytics': patch
'@robota-sdk/agent-telemetry-otel': patch
---

Record charges from the official OpenRouter Chat Completions endpoint once per request, including streamed turns and non-streamed session titles. Provider-call traces and usage exports distinguish reported billing from list-price estimates, including verified zero charges.
