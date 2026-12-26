---
'@robota-sdk/agent-cli': patch
---

`acp` and `mcp serve` end as after a normal close, with exit code 0, when a hook of yours is still running after their client went away. The session gets five seconds to shut down; one that needs longer is left and named in a line on stderr, where the run used to fail with "session shutdown timed out". A shutdown that itself fails still ends the run with an error. When the run had already failed for another reason, that first reason is the one it gives, and what then also fails is a line on stderr.

- After a normal close the client gets five more seconds to take what was already written for it. What it has not read by then is left, with a line on stderr and still exit code 0. A run that fails gives its client the same while for the answers it is still owed, and then for the reason, before it exits with code 1.
- On Windows a client that stops reading while it keeps the pipe open no longer stops the process, neither while `acp` or `mcp serve` still serves it nor when it leaves. In the compiled binary a process warning, or what a library prints with the console itself, can still wait for that client.
- A client that has closed its end no longer crashes the process or fails the run, also when it goes in the middle of an answer: the exit code is 0. Output that is lost for another reason, such as a full disk behind a redirected stdout, ends the run with exit code 1 and a line on stderr.
- When an editor cannot load a session, it is told why, also when that session then fails to shut down.
