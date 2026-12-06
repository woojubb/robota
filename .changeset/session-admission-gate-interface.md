---
'@robota-sdk/agent-interface': patch
---

The session store contract gains an optional durable save. It returns only once the record and the place it lives in are flushed, and throws when that cannot be confirmed; stores that cannot flush omit it.
