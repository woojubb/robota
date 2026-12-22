---
'@robota-sdk/agent-cli': minor
---

`--goal-check <command>` ends a goal only when the command passes: Robota runs it itself when the agent reports the goal done, and a failure goes back to the agent. `--goal-pr <base>` pushes exactly the checked commit and opens or updates a pull request that states what was recorded: commit, model, tool calls, cost, checks and limits. `--goal-continue` with `--resume` or `--continue` goes on with an interrupted goal.

A `--goal` run exits 0 only for a satisfied goal: an interrupted run, and a completion report that was refused or invalid, no longer count as success. `--output-format json` prints one JSON line with the goal, the last reply, the tool calls and the cost.
