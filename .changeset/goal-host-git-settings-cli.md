---
'@robota-sdk/agent-cli': patch
---

A goal's checks, commit and pull request no longer use git settings the agent changed. git runs programs its settings name, such as a clean filter, and the CLI runs git outside the sandbox. When the agent added, changed or removed a setting of the repository that names a program or a place, the goal does not end satisfied, nothing is pushed, and the message names the setting. The CLI runs no hook of the repository for a goal. A goal with `--goal-check` or `--goal-pr` now needs git 2.26 or newer.
