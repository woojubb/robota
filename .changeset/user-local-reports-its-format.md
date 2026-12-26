---
'@robota-sdk/agent-product': minor
---

`executeUserLocalDirectCommand` returns the output format it read from its arguments together with its result, as `format` (`IUserLocalDirectCommandResult`). A caller that writes JSON out differently from text, as a command line does for a program, had to read `--format` from the arguments a second time. It is the format asked for, not a promise that `message` is JSON: a run that fails, and one that sets, disables or deletes a memory item, answers with a sentence in either format.
