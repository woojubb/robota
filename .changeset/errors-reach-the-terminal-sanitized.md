---
'@robota-sdk/agent-cli': patch
---

Text from outside no longer brings its control sequences along in these writes of the CLI to a terminal:

- the errors that end the CLI or stop a start, and those of a print run, `eval`, `trust`, the update check, a server mode, attaching and background sessions;
- warnings, and the notices of a start about its output style, provider, model and the session it resumes;
- the lines of `doctor`, `init`, `--reset`, the provider setup and external events, what `daemon`, `secure`, `mcp add`, `mcp login`, `mcp logout`, `usage` and `usage export` write to stderr, and all of `session release`;
- the questions about trust, resuming, attaching and releasing.

A link whose words hide its target, or a sequence that rewrites the line above, comes out as plain text there. The words stay, unless a sequence among them is never closed: then the rest of its line goes with it. Characters that change the direction of text stay too. The folder and the sources of a trust decision, and the machine that `session release` and `secure migrate` name, are shown whole, with such characters written out as in `<U+001B>`.

The CLI's other writes to a terminal are direct, as they were. Among them are its own fixed sentences, the other results that commands print on stdout, a model's answer in print mode included, and the lines that `acp` and `mcp serve` write themselves. The exit codes are the same.
