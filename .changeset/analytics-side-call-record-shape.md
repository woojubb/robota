---
'@robota-sdk/agent-session-analytics': patch
---

A side call arrives in the common record shape (an observation naming its route, with a tool source, and its usage summary), so the reading that gave a session title's summary an origin of its own is removed. A tool-sourced observation no longer counts as a turn in the usage snapshot and has no prompt root.
