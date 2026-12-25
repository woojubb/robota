---
'@robota-sdk/agent-product': patch
---

`createScheduleCommandModule` and `executeLoopCommand` take an optional clock, `now?: () => number`, from which `/loop` counts the first allowed fire and the expiry of a new fixed-interval loop. The default is `Date.now`.
