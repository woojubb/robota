---
'@robota-sdk/agent-cli': patch
---

The session an editor replaces by loading another one, and the sessions that `--serve` with saved sessions opens beside its first one, are named on stderr when they do not finish shutting down in five seconds, or fail to. They were left without a word, though the end of a turn could be missing from the saved session. The first session of `--serve`, on which every client starts, is named when its shutdown fails or is still not finished after a second five seconds; when it finishes within those, nothing is said, though the end of its turn may be missing all the same.
