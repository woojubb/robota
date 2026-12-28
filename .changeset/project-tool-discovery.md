---
'@robota-sdk/agent-platform': minor
'@robota-sdk/agent-platform-robota': minor
---

Read a project's effective tool access with `GET /v1/project/capabilities` or `PlatformClient.projectCapabilities()` before submitting work. Agent runs report search, page reading and browser access independently. Valid requests for restricted web tools and profile switches now return HTTP 403 with a reason. Malformed input still returns HTTP 400. Deployments can enable project opt-in for search, page reading and the isolated read-only browser. No project gains access without a saved grant. Member runs allow one search and two pages. Usage distinguishes search charges and unreported amounts.
