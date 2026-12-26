---
'@robota-sdk/agent-interface': patch
---

The hand-off contract says what a hand-off does with calls in flight: they refuse it with `in-flight-work`, and an offer's `inventory` has no entry for them. The comment on `IHandoffStateItem` said they were classified there like the working directory or running subprocesses. The code already refused them; no type and no behavior changed.
