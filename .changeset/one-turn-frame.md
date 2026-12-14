---
'@robota-sdk/agent-core': minor
---

One turn frame hosts both kinds of provider. A managed turn that fails now announces its failure through the error hook and the execution error event like any other turn, a cancelled managed turn resolves as interrupted with its text instead of rejecting, and a live managed tool batch reports its tool events to the turn's observers. The managed host applies its two frame-usage rules to every frame, and the managed-run test harness drives the real turn and exposes the turn's execution ID.
