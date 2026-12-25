---
'@robota-sdk/agent-cli': patch
---

Text from outside no longer brings its control sequences along in these writes of the CLI to a terminal, among others:

- errors: what ends the CLI or the interface; what stops a start, other than one from a link; the failure of a print run, of `eval`, of `trust`, of the update check, of `session view`, of attaching, and of starting, stopping, renaming, linking or listing the events of a background session; a stream or transport of a server mode that fails; a provider or another resource of a run that does not close;
- warnings: those that the libraries send to the CLI's log, and those about presets, themes, keybindings, plugins, trace propagation, where host keys are kept, MCP servers and the device mesh;
- the notices of a start about its output style, provider, model, fallbacks, helper, capabilities, context window and the session it resumes; the lines about external events;
- what `doctor`, `init`, `--reset` and the provider setup report, what `daemon`, `secure`, `mcp add`, `mcp login`, `mcp logout`, `usage` and `usage export` report on stderr, and all of `session release`;
- the questions about resuming, attaching and releasing, and the folder and the sources that a question about trust or `trust` shows.

A link whose words hide its target, or a sequence that rewrites the line above, comes out as plain text there. The words stay, unless a sequence among them is never closed: then the rest of its line goes with it. Characters that change the direction of text stay too. The folder and the sources of a trust decision, and the machine that `session release` and `secure migrate` name, are shown whole, with such characters written out as in `<U+001B>`. The source rows of `trust status --json` are those same lines, written for a person; its `workspace` is the exact path.

Other writes of the CLI to a terminal are still direct, as they were. Among them are a sentence of the CLI's own, such as a usage line or what `--attach` says of an argument it does not take; a warning that a library or remote control emits as a warning of the process; the questions that `doctor`, `--reset`, `secure` and the provider setup ask; the lines that the headless and the broker entry write themselves; the other results that commands print on stdout, a model's answer in print mode included; and the lines that `acp` and `mcp serve` write themselves. The exit codes are the same.
