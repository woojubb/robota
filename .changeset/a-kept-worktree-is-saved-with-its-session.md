---
'@robota-sdk/agent-framework': patch
---

A session that is shut down while an agent job works in a worktree of its own saves the worktree that is kept with the job's task, so a resumed session can say where the work is. The record was saved before the job had left its worktree, and only a warning in the log named it.

`InteractiveSession.shutdown()` saves the record as before and once more when every such job has let go of its worktree and one is kept. A host that gives up on the shutdown between the two saves loses the name of the worktree and nothing else of the record. One that gives up before the first loses that save too, and with it the end of a turn that was still running can be missing.
