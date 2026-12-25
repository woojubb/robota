---
'@robota-sdk/agent-cli': patch
---

`/exit`, a restart and a workspace move from the terminal shut the CLI down properly on Windows: the session is closed, what it started is ended and the exit code is 0. The CLI used to send itself a signal there, which ended the process at once with exit code 1.
