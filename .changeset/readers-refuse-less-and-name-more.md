---
'@robota-sdk/agent-product': patch
---

Four inputs that failed are read:

- `/schedule in <N><unit>` with a duration past the last date there is answers with the usage instead of throwing a `RangeError`.
- An output style file with CRLF line endings loads as the same file with LF does.
- An output style file with the key `constructor` is refused for an unknown field, not for a duplicate one.
- `/context list` no longer throws when the conversation holds a tool call without arguments.
