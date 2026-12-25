---
'@robota-sdk/agent-cli': patch
'@robota-sdk/agent-executor': patch
---

A subagent that commits its work in its own worktree no longer loses it. An empty `git status` made the worktree count as clean, so it was removed and its branch deleted with the commits on it. It is now kept like one with uncommitted changes, and the result names its path and branch and says how many commits it has.

`ISubagentWorktreeAdapter.isClean` is to answer `false` for a worktree with commits too. When an adapter describes no status, the result no longer calls a kept worktree dirty.
