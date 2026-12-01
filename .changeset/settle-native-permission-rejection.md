---
'@robota-sdk/agent-core': patch
'@robota-sdk/agent-cli': patch
---

Continue a native conversation after a verified permission or input rejection (HTTP 403 or 422) before any tool work. The host records a fixed failure message with the HTTP status.
