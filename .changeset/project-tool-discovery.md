---
'@robota-sdk/agent-platform': minor
'@robota-sdk/agent-platform-robota': minor
---

Read a project's effective tool access with `GET /v1/project/capabilities` or `PlatformClient.projectCapabilities()` before submitting work. Agent runs report search, page reading and browser access independently. Valid requests for restricted web tools and profile switches now return HTTP 403 with a reason. Malformed input still returns HTTP 400. No existing key receives new permissions.
