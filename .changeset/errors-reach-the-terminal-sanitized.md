---
'@robota-sdk/agent-cli': patch
---

Text from outside no longer brings its control sequences along when the CLI writes it to a terminal for a person. That holds for everything the CLI itself writes there: errors, warnings, notices, questions, help, and the text that commands print on stdout, such as the reports of `usage`, `session list`, `session analyze`, `eval`, `daemon` and `doctor`, also when they go to a pipe or a file.

A link whose words hide its target, or a sequence that rewrites the line above, comes out as plain text. The words stay, unless a sequence among them is never closed: then the rest of its line goes with it. A tab between words becomes a space. Characters that change the direction of text stay too. The folder and the sources of a trust decision, and the machine that `session release` and `secure migrate` name, are shown whole, with such characters written out as in `<U+001B>`.

What a program reads stays as it is, byte for byte:

- the JSON of `usage --format json`, `session list --format json`, `user-local --format json`, and of `daemon start`, `daemon status`, `trust status` and `session events list` with `--json`; the source rows of `trust status --json` are the lines a person sees, and its `workspace` is the exact path;
- the answer of a print run, as text too, since a print run is made to be piped;
- the protocol of `acp` and `mcp serve` and the log lines of the two on stderr;
- on stderr as well, the reason why a headless runtime or the workspace-root broker ended, the line in which `--serve` says where its WebSocket listens, and the records of the console telemetry exporter;
- the output of a hosted run, which comes from the CLI in its task VM.

Four outputs are not the CLI's own writes and are as they were: what the terminal interface shows, which it sanitizes itself; what a library prints, such as a warning of the process; the dialog in which a passphrase, a recovery key or a confirmation is typed at the terminal; and what the launcher prints when the CLI does not load. The exit codes are the same.
