---
'@robota-sdk/agent-executor': minor
---

The work of a subagent that failed or was cancelled in a worktree of its own can be found again: the task names the kept worktree in the fields a finished one has (`worktreePath`, `branchName`, `worktreeStatus`, `worktreeNextAction`), and `background_task_updated` says so. The same holds for a worktree that changed after the job had answered, and for one left by a job that threw at its start. Only a warning in the log told of it, which the agent that started the job never sees.

A worktree git cannot judge is kept and named as well, and `worktreeStatus` gives git's reason. A job that had finished when git could not be asked was reported as failed and lost its output; it now keeps its answer.

`released` on a job's handle, and on a task's, carries that worktree (`IKeptTaskWorktree`). The warning stays, for a session whose host does not wait until the worktree is named, and says what to do with it.

`IBackgroundTaskManager` gains `whenReleased(taskId)`: it resolves once the runner has let go of the task and the worktree kept for it is on the task, which can be well after the task was cancelled. Whoever saves tasks as a session ends waits for it. A manager of your own has to offer it.
