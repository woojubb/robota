---
'@robota-sdk/agent-framework': patch
'@robota-sdk/agent-interface': patch
---

An autonomous goal turn counts as progress only when a tool call other than the goal report started. A turn whose calls were all refused (by a permission rule or a hook, unknown tool, invalid arguments or skipped) now counts toward the no-progress limit, so a goal stops with `no-progress` instead of running to its iteration limit. A call that started and then failed (a timeout, a signal, an error it reported or threw, or a body that completed with no result) is still progress. `IToolSummary.outcome` gains `'failed'` for such a call: `'executed'` is a call that succeeded, `'not-executed'` one that never started. Only a report that succeeded can satisfy a goal.
