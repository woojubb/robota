---
'@robota-sdk/agent-product': patch
---

`executeEditorCommand` and `createEditorCommandModule` take the editor to open as an optional last argument (`IResolvedEditor`, a program and its arguments), so a host can name a program whose path holds a space. Without it `/editor` opens the one `$VISUAL` or `$EDITOR` names, as before.
