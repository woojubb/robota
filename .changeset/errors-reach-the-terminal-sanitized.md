---
'@robota-sdk/agent-cli': patch
---

Text from outside that the CLI prints on the terminal around a session no longer brings its control sequences along: the messages of errors, such as a provider's answer, a value of a settings file or the last words of a background session, and the notices and questions of the startup. A link whose words hide its target, or a sequence that rewrites the line above, comes out as plain text. The words stay, unless a sequence among them is never closed: then the rest of its line goes with it. Characters that change the direction of text stay too. The exit codes are the same, and what another program reads is not altered: the results on stdout, a model's answer in print mode included, and what `acp` and `mcp serve` log while they serve.
