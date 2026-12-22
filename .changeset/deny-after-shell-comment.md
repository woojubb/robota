---
'@robota-sdk/agent-core': patch
'@robota-sdk/agent-tools': patch
---

A deny rule and the critical-path check now judge the last command of a line that a comment-like text used to hide: `${…}`, a here-document body, a backtick, `$((…))`, a carriage return, vertical tab, form feed or no-break space before `#`, and a PowerShell block comment. A `#` is a comment only where the shell reads one, so a quote or backtick in a real comment no longer hides the next line. The OS sandbox splits lines the same way, so an excluded program in such a line stays confined.
