---
'@robota-sdk/agent-interface': minor
'@robota-sdk/agent-session': minor
'@robota-sdk/agent-framework': minor
---

A goal can carry requirements: `setGoal(objective, { requirements: { checks, commit } })`. When the agent reports the goal satisfied, the host runs the checks as the session's own shell commands run, on one unchanged source, and only a pass ends the goal; a failure goes back to the agent as the next iteration. The goal state keeps the requirements, the starting source and the latest verification.

Headless goal runs report one result that is a success only for a satisfied goal: an interrupted, refused or failed run no longer hangs or exits 0, JSON output is JSON only and carries the goal state and the last reply, `continueGoal` goes on with an unfinished goal, and `onEnded` lets a product add to the result. A turn left from an earlier goal no longer advances a new one, and how a goal ended stays in the record when its session is resumed.

`buildGoalStartPrompt` takes the goal instead of its objective. The unused `planSelfHostingVerification` and `transitionSelfHostingLoop` are removed.
