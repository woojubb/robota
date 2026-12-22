---
'@robota-sdk/agent-interface': patch
'@robota-sdk/agent-session': patch
'@robota-sdk/agent-framework': patch
---

A goal's verification and pull request no longer use git settings the agent changed. git runs programs its settings name, such as a clean filter, and the host runs git outside the sandbox. The settings the repository had when the goal started are saved with the goal, each with a digest of its value, and those of repositories inside it too. When one was added, changed or removed, the goal does not end satisfied, nothing is pushed, and the message names the setting. A goal that is continued later is held to the same settings. The host also runs no hook while it reads the working tree. `user`, `author`, `committer`, `branch`, `advice` and `color` settings may change.
