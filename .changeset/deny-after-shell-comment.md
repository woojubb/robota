---
'@robota-sdk/agent-core': patch
'@robota-sdk/agent-tools': patch
---

A deny rule now sees a command that follows a shell comment holding a quote, a backtick or `$(`. Such a quote no longer hides the rest of the line, so `git status # '` followed by `touch ran` is judged as two commands. The OS sandbox splits lines the same way.
