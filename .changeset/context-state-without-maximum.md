---
'@robota-sdk/agent-core': minor
'@robota-sdk/agent-interface': minor
'@robota-sdk/agent-transport': minor
'@robota-sdk/agent-framework': minor
'@robota-sdk/agent-product': minor
'@robota-sdk/agent-ui-terminal': minor
'@robota-sdk/agent-session': patch
'@robota-sdk/agent-session-analytics': patch
'@robota-sdk/agent-ui-web': patch
---

A context state can say that no window is known. `IContextWindowState.maxTokens`, `usedPercentage` and `remainingPercentage` become optional and are stated together or not at all; `IUsageSnapshot.contextMaxTokens` and `contextUsedPercentage` likewise, and the wire compaction event's `beforeUsedPercentage` and `afterUsedPercentage` are optional. Readers of these members must handle their absence. The session log codec and the personal-usage decoder accept the share all present or all absent and report anything else. A side request and a source-attributed usage summary no longer record a zero maximum, and `/context`, `/compact`, the terminal status bar and usage summary, and the web status control print the used tokens alone when there is no maximum.
