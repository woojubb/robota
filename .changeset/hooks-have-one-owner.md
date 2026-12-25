---
'@robota-sdk/agent-core': patch
'@robota-sdk/agent-executor': minor
'@robota-sdk/agent-session': patch
'@robota-sdk/agent-framework': patch
'@robota-sdk/agent-subagent-runner': patch
---

`Session.shutdown()` and `whenBackgroundHooksSettled()` wait for every hook fired for the session without being awaited, whichever package fires it: `SubagentStart`, `SubagentStop`, `WorktreeCreate`, `WorktreeRemove`, and the hooks of a subagent or fork that runs in the same process. Before, they knew only the hooks the session fired itself, and the others could still run after the shutdown. `agent-core` exports the owner, `BackgroundHooks`, and `Session` accepts one as `backgroundHooks`. The options of `createWorktreeSubagentRunner` state `trackBackgroundHook`, which hands its hooks to that owner.
