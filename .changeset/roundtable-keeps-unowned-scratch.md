---
'@robota-sdk/agent-roundtable': patch
---

`FileConversationStore` no longer removes scratch files (`.tmp-…`) when it opens a conversation. It took a scratch file for abandoned when no process with the id in its name ran, which is also how a live writer in another container of the host looks, and that writer's commit or claim then failed. A scratch file a killed writer left now stays beside the records; it is never read.
