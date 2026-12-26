---
'@robota-sdk/agent-core': patch
---

What a package declares about a tool with `registerToolPermissionProfile` holds in every copy of `agent-core` loaded in the process. When the tools and the session loaded different copies, the session's copy knew nothing of the tools: a call that cannot be taken back ran without asking under `bypassPermissions`, and a deny rule scoped to an argument asked instead of refusing. A copy of an earlier version still keeps its declarations to itself.
