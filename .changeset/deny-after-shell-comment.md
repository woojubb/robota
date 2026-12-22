---
'@robota-sdk/agent-core': patch
---

A quote, a backtick or `$(` in a shell comment no longer hides the commands on the lines after it. `git status # it's`, a line break and `touch ran` is judged by a deny rule on `touch` and by the critical-path check, and the OS sandbox does not take such a line for one command. A comment can only add commands to what a line is judged by, never remove one.
