---
'@robota-sdk/agent-os': patch
---

`IFileAuthorityTestHooks` takes an optional `isRootFileSystemSupported`, so a test of root comparison
does not depend on the file system its temporary directory is on. The production entry points are
unchanged.
