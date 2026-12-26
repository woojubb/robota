---
'@robota-sdk/agent-cli': patch
---

`mcp login` takes a client secret or a pasted redirect URL that is typed at a terminal only when Enter ends it. Ctrl-D, or a terminal that goes away, cancels the question; before, what was typed so far was taken as the answer, the question waited without end, or the command crashed on the read error. A secret piped in without a line break is still taken when the pipe ends, but not when the pipe breaks before that.
