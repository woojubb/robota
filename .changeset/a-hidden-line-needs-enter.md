---
'@robota-sdk/agent-cli': patch
---

`mcp login` takes a client secret or a pasted redirect URL that is typed at a terminal only when Enter ends it. Ctrl-D, or a terminal that goes away, cancels the question; before, what was typed so far was taken as the answer, the question waited without end, or the command crashed on the read error. A secret piped in without a line break is still taken when the pipe ends, but not when the pipe breaks before that.

The keys at these two questions now do what they do where a passphrase is typed. Arrow keys and other keys that send an escape sequence, keys pressed with Alt, Tab and the other control characters are ignored, and so are the marks some terminals put around a paste; before, they became part of the hidden value. Escape is ignored too, together with the character typed right after it, or with more than one when that character is `[` or a capital O. Ctrl-U clears the line; before, it became part of the value. Backspace removes a whole character, also an emoji. A value that is too long is refused when Enter ends it, so it can still be shortened; before, the question ended at the first character too many, and the rest of a long paste could reach the shell.

Where a passphrase, a recovery phrase or another line is typed at such a question, an arrow key pressed right after Escape or together with Alt, and F1 to F5 on the Linux console, no longer leave characters in what was typed.

A secret piped in is still taken character for character. A character outside ASCII that arrives in two parts, typed or piped, is no longer garbled.
