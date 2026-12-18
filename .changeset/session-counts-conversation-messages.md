---
'@robota-sdk/agent-session': patch
---

`Session.getMessageCount()` returns the messages the conversation holds, as its saved record counts them, instead of the turns completed in this process. A resumed session no longer reports zero messages in `/cost`, a cleared one reports zero, and `/compact` reports the messages it removed.
