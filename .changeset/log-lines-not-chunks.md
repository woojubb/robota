---
'@robota-sdk/agent-executor': patch
---

A background or scheduled command's log has one entry per line, and its output keeps every character, wherever the pipe cut them: a line or a multibyte character that arrived in two chunks was two entries, or replacement characters. A line that is still being written, such as a prompt, stays visible at the end of the log, and a reader who reads on from its last cursor gets that line whole.
