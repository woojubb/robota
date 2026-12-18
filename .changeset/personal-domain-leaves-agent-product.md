---
'@robota-sdk/agent-product': minor
---

Remove the `./personal` subpath. The personal agent's domain (the knowledge wiki, goals, cases, connectors, channels, delivery and their stores) now lives in the personal agent app, which was its only user; nothing else in the SDK imported it.
