---
'@robota-sdk/agent-framework': patch
---

A session that is shut down while an agent job works in a worktree of its own saves the worktree that is kept with the job's task, so a resumed session can say where the work is. The record was saved before the job had left its worktree, and only a warning in the log named it.

`InteractiveSession.shutdown()` saves the record as before and once more when such a job has let go of a worktree that is kept. A host that gives up on the shutdown before that loses the name of the worktree and nothing else of the record.
