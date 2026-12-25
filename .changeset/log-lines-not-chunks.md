---
'@robota-sdk/agent-executor': patch
---

A background or scheduled command's log has one entry per line, and its output keeps every character, wherever the pipe cut them: a line or a multibyte character that arrived in two chunks was two entries, or replacement characters. A line longer than 65,536 UTF-16 code units is logged as several entries of at most that length. A line that is still being written, such as a prompt, stays visible at the end of the log, and a reader who reads on from its last cursor gets that entry whole.

A monitor matches a line longer than 65,536 UTF-16 code units piece by piece, so a pattern cannot match across two pieces. It used to hold such a line without a bound, and output that never ended a line ended the host process.
