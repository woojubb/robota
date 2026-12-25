---
'@robota-sdk/agent-transport': patch
---

`MeshDht.latestLists` returns what has been read from the peers so far, each one's newest lists. A list was lost when another store or peer had not answered before the lookup ended, or when a later lookup found nothing.
