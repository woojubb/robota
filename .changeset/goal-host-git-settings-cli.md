---
'@robota-sdk/agent-cli': patch
---

A goal's checks, commit and pull request no longer use git settings the agent changed. git runs programs its settings name, such as a clean filter, and the CLI runs git outside the sandbox. When a setting of the repository was added, changed or removed since the goal started, the goal does not end satisfied, nothing is pushed, and the message names the setting. A few common ones that name neither a program nor a place, such as `user.name` or `pull.rebase`, may change. A goal continued with `--goal-continue` is held to the same settings. The CLI runs no hook of the repository for a goal. A goal with `--goal-check` or `--goal-pr` now needs git 2.26 or newer.
