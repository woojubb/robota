---
'@robota-sdk/agent-local-host': patch
---

`openNativeSecureOwner` takes `deadline`, until which a runtime may answer, start and admit its owner, in place of the limit each of those steps has of its own. That includes opening the link. Asking the workspace broker and waiting for another start keep their own limits. Without a deadline every limit is what it was.
