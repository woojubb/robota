---
'@robota-sdk/agent-product': patch
---

`/editor` keeps the buffer a host places in its own directory in a folder the process owns through a marker it holds, from `@robota-sdk/agent-session/node`. A folder a killed process left there is recognised as nobody's by the host's next sweep, and one whose process runs is never taken. A buffer folder that cannot be removed when the editor closes no longer costs the composed message: the message is returned, and the folder goes when the process ends.
