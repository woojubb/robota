---
'@robota-sdk/agent-interface': patch
'@robota-sdk/agent-session': patch
'@robota-sdk/agent-framework': patch
'@robota-sdk/agent-cli': patch
---

A goal's verification and pull request no longer use git settings the agent changed. git runs programs its settings name, such as a clean filter, and the host runs git outside the sandbox. The settings the repository, and each one inside it, had when the goal started are saved with the goal as digests. When one was added, changed or removed, the goal does not end satisfied, nothing is pushed, and the message names the setting. A goal that is continued later is held to the same settings. Common settings that name neither a program nor a place, such as `user.name` or `pull.rebase`, may change, and so may the person's own settings outside the repository. The host runs no hook of the repository. A goal with requirements now needs git 2.26 or newer.
