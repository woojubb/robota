---
'@robota-sdk/agent-cli': patch
---

Each write that the CLI's own source makes to stdout or stderr now leaves through one of two files, or on a stream that one of them hands out for a named use, and a test holds that.

The first file is for what a person reads, and removes the control sequences of what the text quotes. Examples of what goes through it are errors and warnings of the CLI, the questions before a start, and the text that `daemon`, `usage` and `session list` print, also when it goes to a pipe or a file. A link whose words hide its target, or a sequence that rewrites the line above, comes out as plain text there. The words stay, unless a sequence among them is never closed: then the rest of its line goes with it. A tab between words becomes a space. Characters that change the direction of text stay.

The second file writes as it is, for a program. Examples are the JSON of `usage --format json` and `daemon status --json`, the answer of a print run, as text too, and the protocol of `acp` and `mcp serve`. In `trust status --json`, `workspace` is the exact path, while the source rows are the lines a person sees.

Some names are shown whole, for example the folder and the sources of a trust decision, the machine that `session release` or `secure migrate` names, and the MCP server in the notice that a scope is missing. A character in them that cannot be seen for what it is, be it a control character, one that shows as nothing, or a space other than the plain one, is written out as in `<U+001B>`, and so is the `<` of a `<U+` that the name itself holds.

This says nothing of what other code prints in the same process: a library, Node itself for a warning of the process or a crash, or the launcher when the CLI does not load.

The exit codes are the same but for one: Ctrl-C or Ctrl-D at the question of `doctor --repair` ends with 1 and says so. It ended with 0 without a word.
