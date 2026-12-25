---
'@robota-sdk/agent-executor': minor
---

The worktree of an isolated subagent is removed once nothing of the job runs in it any more, instead of when the job answers. A process that was still leaving, or a hook still working there, lost its directory, and Windows refused the removal.

- The result's metadata says what was decided: `worktreeDecision` is `keep`, with the path, branch and status as before, or `remove`. It replaces `worktreeRemoved`, which claimed a removal that had yet to happen.
- `released` on the job's handle settles after the removal, and an isolated job always has it.
- `shutdown()` of the parent session waits for the removal and its `WorktreeRemove` hook.
- Changes made after the answer keep the worktree. That, and a removal that fails, are logged and leave the job's outcome alone.
