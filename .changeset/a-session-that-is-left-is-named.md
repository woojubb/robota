---
'@robota-sdk/agent-cli': patch
---

A session that is left behind is named on stderr when it does not finish shutting down in five seconds, or fails to. That now holds for the session an editor replaces by loading another one, and for the sessions `--serve` keeps for its clients: they were left without a word, though the end of a turn could be missing from the saved session.
