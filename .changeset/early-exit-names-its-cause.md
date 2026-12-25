---
'@robota-sdk/agent-subagent-runner': patch
---

A subagent worker that dies before its result is reported once its stderr has been read to the end, so the message carries the line that says why. The parent used to read that text when it was told of the exit, which can come first. It waits as long as it already waited for the worker's channel to close, and no longer: a process the worker left behind that keeps stderr open delays the report by at most five seconds.
