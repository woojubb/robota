---
'@robota-sdk/agent-framework': patch
---

An autonomous goal turn counts as progress only when a tool call other than the goal report actually ran. A turn whose calls were all refused by a permission rule, or failed before their body ran, now counts toward the no-progress limit, so a goal stops with `no-progress` instead of running to its iteration limit. A turn in which at least one call executed still counts as progress.
