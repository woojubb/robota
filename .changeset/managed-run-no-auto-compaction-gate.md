---
'@robota-sdk/agent-session': patch
---

Stop running the automatic compaction check under a managed provider, which cannot be compacted: a long managed conversation is no longer refused on every later turn, and its context state is still reported.
