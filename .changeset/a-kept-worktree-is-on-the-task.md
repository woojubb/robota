---
'@robota-sdk/agent-executor': minor
---

The work of a subagent that failed or was cancelled in a worktree of its own can be found again: the task names the kept worktree in the fields a finished one has (`worktreePath`, `branchName`, `worktreeStatus`, `worktreeNextAction`), and `background_task_updated` says so. The same holds for a worktree that changed after the job had answered. Only a warning in the log told of it, which the agent that started the job never sees.

`released` on a job's handle, and on a task's, carries that worktree (`IKeptTaskWorktree`). The warning stays, for a session that ends before anyone reads the task, and says what to do with the worktree.
