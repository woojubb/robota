---
'@robota-sdk/agent-interface': minor
'@robota-sdk/agent-framework': minor
'@robota-sdk/agent-subagent-runner': patch
'@robota-sdk/agent-session': patch
---

A delegated run reports its spend to its parent. The agent background-task result gains `spendByModel`, the run's settled provider calls folded by the model that answered with core's fold. The in-process runner and the child-process worker collect their session's calls through `onProviderCall` (now accepted by `createSubagentSession`), and the parent records the child's usage observation with one share per model and the folded cost, so a child's billed calls stay billed and its unpriced calls are counted as calls instead of one unpriced run. The framework exports `createChildSpendCollector` and `createSubagentSession` accepts `onProviderCall`. The session record decoder accepts the new result member.
