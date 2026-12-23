---
'@robota-sdk/agent-mcp': minor
---

The file OAuth refresh lock is one marker per credential that the refreshing process keeps locked, from `@robota-sdk/agent-os/node-lock`: `<digest>.owner` in the directory the lock is given. A holder that runs is never displaced, however long it takes, and one that was killed is out of the way at once. A marker whose lock this machine cannot see keeps a refresh waiting until `lock-timeout`.

`IFileOAuthRefreshLockOptions` keeps `timeoutMs` and `pollMs` and loses `staleMs` and `fs`. The `.lock` directories and `.guard` files of earlier versions are neither read nor removed, so two versions must not refresh in one directory at the same time.
