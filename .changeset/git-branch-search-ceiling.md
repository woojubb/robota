---
'@robota-sdk/agent-framework': patch
---

`resolveGitBranchFromNodeHost` takes an optional `{ ceiling }`: moving up from the working directory, the search for a repository looks neither in that directory nor above it, as git treats `GIT_CEILING_DIRECTORIES`.
