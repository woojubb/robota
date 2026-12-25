---
'@robota-sdk/agent-framework': patch
---

An edit checkpoint store given a clock (`now`) also bounds the reclamation of abandoned turn directories by it, where only the dates of its checkpoints followed it before. A store without one behaves as it did.
