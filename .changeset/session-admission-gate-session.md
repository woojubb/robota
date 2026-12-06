---
'@robota-sdk/agent-session': patch
---

The file session store offers a checked durable save. It flushes the record before replacing the previous one, then the directory it lives in and any directory the save created, and throws when a step cannot be confirmed instead of skipping it.
