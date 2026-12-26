---
'@robota-sdk/agent-cli': minor
---

Each write that the CLI's own source makes to stdout or stderr now leaves through one of two files, or on a stream that one of them hands out for a named use. A test refuses the ways around them that it knows by the names in the source.

The first file is for what a person reads, and removes the control sequences of what the text quotes. Among what goes through it are the error with which the terminal interface ends the CLI, the questions before a start, and the text that `daemon`, `usage` and `session list` print, also when it goes to a pipe or a file. A link whose words hide its target, or a sequence that rewrites the line above, comes out as plain text there. The words stay, unless a sequence among them is never closed: then the rest of its line goes with it. A tab between words becomes a space. Characters that change the direction of text stay.

The second file writes as it is, for a program. Among what goes through it are the JSON of `usage --format json` and `daemon status --json`, the answer of a print run, as text too, the protocol of `acp` and `mcp serve`, and the errors that the headless entry, the broker entry and the delivery of `acp` report to the process that started them. In `trust status --json`, `workspace` is the exact path, while the source rows are the lines a person sees.

Some names are shown whole, for example the folder and the sources of a trust decision, the machine that `session release` or `secure migrate` names, and the MCP server in the notice that a scope is missing. In them, a control character, a format character, a space other than the plain one, a line separator, the empty Braille pattern, and a character that Unicode has a display ignore by default are written out as in `<U+001B>`, and so is the `<` of a `<U+` that the name itself holds.

This says nothing of what other code prints in the same process: a library, Node itself for a warning of the process or a crash, the launcher when the CLI does not load, or the check of the Node version in front of the bundle.

A question that nobody answers, because of Ctrl-C, Ctrl-D or an input that ends, now ends `doctor --repair`, `--reset`, `trust grant`, a start that asks about trust, a resume that asks about a session, `secure disable`, `secure enable` and `secure migrate` with exit code 1. That holds whether the question stands on a terminal or in a pipe, and also when the same Ctrl-C ends the rest of a pipeline. One line on stderr says that the question was not answered, what was done and what was not. The exit code is 4 where `secure enable` or `secure migrate` had repaired a swapped sealing key before the question. `session release --force` ends at its question too when Ctrl-C or Ctrl-D leaves it; before, it took that for a no and went on to the marker of the other store.

An answer to one of these questions is a line that Enter ended. What was typed without Enter is no answer when the input ends or the terminal goes away, and was none before.

Before, a question on a terminal ended `doctor --repair` with 0 and no word, and the other commands with 1 and the name or the message of the runtime's own error. With the question in a pipe, those of them that ask there ended with 0 and no word at Ctrl-D, and by the signal at Ctrl-C.

The last question of `secure enable` and `secure migrate`, whether the migrated sessions are yours, was another case: the command said that nothing was changed, and went on as after a no. Now the line says that the migration is done and that the sessions are not marked as yours, and `secure enable` stops before it turns secure conversations on. No session starts until `secure enable` has run again; it goes on from there and does not ask about those sessions a second time.
