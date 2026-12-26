---
'@robota-sdk/agent-product': minor
---

`executeUserLocalDirectCommand` returns the output format it read from its arguments together with its result, as `format` (`IUserLocalDirectCommandResult`). A caller that writes JSON out differently from text, as a command line does for a program, had to read `--format` from the arguments a second time.
