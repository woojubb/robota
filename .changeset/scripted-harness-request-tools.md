---
'@robota-sdk/agent-framework': patch
---

`ScriptedSessionHarness` in `@robota-sdk/agent-framework/testing` gains `requestTools`, the tool schemas each provider request carried, as the provider was sent them. A test can now check the tool text a request received after a sandbox or settings change.
