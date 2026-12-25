---
'@robota-sdk/agent-executor': patch
---

`ISubagentJobHandle` gains the optional `released`: a promise that settles once nothing of the job is left. Its process is gone, and everything the runner held for it is let go: the lease of its record, its watches of the parent's sandbox and sealing key. It settles after `result`, which a job can give while its process is still leaving, and never rejects. The worktree runner passes it on for the job it isolates. A runner whose jobs have no process of their own leaves it out.
