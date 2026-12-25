---
'@robota-sdk/agent-framework': patch
---

The identity of a workspace takes one git process instead of two, and on Windows that process opens no console window. A session asks for it about a hundred times while it starts. A background session has no console on Windows, so there each git opened one: a start in a trusted repository could run out of its time. A worktree in a folder whose name ends in a space no longer gets the identity, and so the trust, of a worktree of the same repository beside it that is named the same without the space; a separate repository there no longer gets that folder as its root. A folder whose path contains a line break has no identity, since git does not tell where such a path ends.
