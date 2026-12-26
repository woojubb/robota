---
'@robota-sdk/agent-cli': minor
---

When a session fails to shut down or takes longer than five seconds, the CLI names it on stderr because the end of a turn may be missing from the saved session. This covers a session an editor replaces and every session of `--serve`, including its first session and a run with `--no-session-persistence`. The runtime waits for its first session only once. A host's `leaveTimer` applies to that wait too.
