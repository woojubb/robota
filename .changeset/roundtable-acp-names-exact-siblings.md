---
'@robota-sdk/agent-roundtable-acp': patch
---

`@robota-sdk/agent-roundtable-acp` installs the other `@robota-sdk` packages it needs, `agent-os` and `agent-roundtable`, at exactly the versions it was built and tested with. Before, it accepted later ones, and a later minor could have removed something it uses.
