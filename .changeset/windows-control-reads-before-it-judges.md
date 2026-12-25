---
'@robota-sdk/agent-cli': patch
'@robota-sdk/agent-local-host': patch
---

On Windows a background session's control reads what has already arrived before it says that the other side is out of time, as it does on macOS and Linux. A request or an answer that came within the last ten milliseconds could be taken for none.
