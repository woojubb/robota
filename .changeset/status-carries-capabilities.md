---
'@robota-sdk/agent-interface': minor
'@robota-sdk/agent-transport': minor
'@robota-sdk/agent-framework': minor
---

The session status snapshot carries `capabilities`, what the session's provider lets the host do, read from the live provider each time. The member is required: the wire decoder refuses a `session_status` frame without it or with it malformed, so a newer client cannot attach to an older daemon.
