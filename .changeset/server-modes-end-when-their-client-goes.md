---
'@robota-sdk/agent-cli': patch
---

`acp` and `mcp serve` end as after a normal close, with exit code 0, when a hook of yours is still running after their client went away. The session gets five seconds to shut down; one that needs longer is left and named in a line on stderr, where the run used to fail with "session shutdown timed out". A shutdown that itself fails still ends the run with an error. When the run had already failed for another reason, that first reason is the one it gives, and what then also fails is a line on stderr.

- Everything already written for the client is handed over before the process exits, and a client that has stopped reading no longer crashes it.
- When an editor cannot load a session, it is told why, also when that session then fails to shut down.
