---
'@robota-sdk/agent-tools': patch
---

A `Shell` or `Bash` call that times out or is aborted settles once the command and everything in its process group has ended, instead of at once with the processes still running. A command that ends on SIGTERM is reported as soon as it has ended; one that ignores it is killed after the 2 second grace and reported then, at most about three seconds late. A sandbox's clean-up after the command has run by the time the call settles.

A command that signals its own process group (`kill 0`) ends its call with exit code 143 instead of holding it until the timeout.
