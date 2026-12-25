---
'@robota-sdk/agent-framework': patch
---

A workspace trust grant given right after `git init` is kept. The key a grant is stored under took the repository's birth time only once its `.git` directory had changed in a later tick of the file system's clock, so on a file system with coarse times (ext4) an early grant was recorded under another key and dropped by the next change. The key now has one form for the life of the directory. A grant recorded under the other form asks for trust once more.
