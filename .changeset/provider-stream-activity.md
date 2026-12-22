---
'@robota-sdk/agent-core': patch
---

Every event of a provider stream counts as activity for the idle timeout. A model that thinks for a while without showing it, or writes a long tool input, is no longer cut off after 120 seconds although its stream is alive.
