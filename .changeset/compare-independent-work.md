---
'@robota-sdk/agent-cli': minor
'@robota-sdk/agent-app': minor
---

Run the same prompt in separate Git worktrees with `/agent parallel --compare`. Use `/agent status` to find the results and retained worktrees in launch order. In the graphical workspace, compare results in the Agents panel and filter sessions to find the ones waiting for you.

Confined shell commands and goal checks get a private temporary folder. Use `"$TMPDIR"` on macOS for temporary files.
