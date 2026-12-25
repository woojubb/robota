---
'@robota-sdk/agent-os': patch
---

On Windows `killProcessTree` is over only once the whole tree has ended, as it is on POSIX for a process group. It settled with the direct child, which is often a launcher such as Git for Windows' `git.exe`, while the program behind it was still ending and holding its working directory, so removing that directory right after a stop could fail with `EBUSY`.
