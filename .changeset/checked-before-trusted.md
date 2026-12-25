---
'@robota-sdk/agent-framework': patch
---

- Edit checkpoints kept in a directory of their own refuse a link anywhere under it, on every platform. Before, a linked directory was followed when a file behind it was read, written, replaced or listed, and on Windows a linked file was followed too.
- The permission classifier no longer loses the git remotes of a repository when git takes more than two seconds. The host's `readGitRemotes` is given the cancellation of the call being judged and has no time limit of its own; a read that was cancelled is not remembered as "no remotes". A command the model runs is told of the cancellation of its tool call, so the check of a `/monitor` command stops with the turn.
- `scriptedSession` leaves no temporary workspace behind when it refuses its options or cannot start.
