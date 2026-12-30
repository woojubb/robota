# @robota-sdk/agent-os

## 3.5.1
### Patch Changes

- Keep stable file handles private and release them consistently after reads and writes, including failed operations.

## 3.5.0
### Minor Changes

- 713468b: On Windows `killProcessTree` is over only once the whole tree has ended, as it is on POSIX for a process group. It settled with the direct child, which is often a launcher such as Git for Windows' `git.exe`, while the program behind it was still ending and holding its working directory, so removing that directory right after a stop could fail with `EBUSY`.
- 450a64f: `IFileAuthorityTestHooks` takes an optional `isRootFileSystemSupported`, so a test of root comparison
  does not depend on the file system its temporary directory is on. The production entry points are
  unchanged.

## 3.4.0
### Minor Changes

- 22591e6: `@robota-sdk/agent-os/node-lock` keeps ownership markers: a marker is a file its owner keeps locked for as long as it owns, so whether the owner still runs is asked of the kernel and no longer inferred from a process id, a start time or a namespace. A process that crashed in a container is recognised as gone by the next container of the same machine, and a live one in another container is never displaced.
  
  `createProcessMarkers(directory)`, and `createProcessMarkersInOpenDirectory(descriptor)` on Linux, give `acquire`, `join`, `inspect` and `remove`; the types of what those take and answer are the marker port's, which `@robota-sdk/agent-core` alone exports. `createProcessScopedDirectory`, `inspectProcessScopedDirectories` and `sweepStaleProcessScopedDirectories` keep folders a process owns through such a marker; `createProcessScopedDirectory` returns the folder's `path` and `remove()`. These replace what `@robota-sdk/agent-core/node` exported. `@robota-sdk/agent-os/node-lock/testing` leaves markers and folders as another process or machine would, for tests.
  
  A marker or a process-owned folder written by an earlier version reads as unknown: it stands until it is removed by hand or by force.
  
  The operation lock opens its file close-on-exec explicitly, as the markers do, so a process started while the lock is held never keeps it, under Bun as under Node.

## 3.3.3
### Patch Changes

- 7e88f38: `killProcessTree` with `processGroup` now keeps ending the process group after the direct child has exited: members that outlived it or ignore the signal are signalled and, once the grace passes, killed, and the call resolves only when the group is empty or a brief bounded wait after that kill has passed.

## 3.3.2
### Patch Changes

- 285627c: The error `killProcessTree` throws for a child that never spawned no longer carries the retired `[agent-process]` prefix and now reads as a plain sentence naming the helper and the missing pid.

## 3.3.1
### Patch Changes

- Refresh the package README so the npm page shows the current package layout, install steps and environment variable names.

## 3.3.0
### Minor Changes

- 913d334: The host primitives are now one package, `@robota-sdk/agent-os`, with one subpath each: `file-authority` (and `file-authority/testing`), `node-lock` and `process`. Import the subpath you use (`@robota-sdk/agent-os/process`); there is no root export, and a bundle that imports `process` contains no native binding. Koffi is now an optional peer dependency pinned to `3.3.1`: a project that imports `file-authority` or `node-lock` installs it itself, and a project that imports only `process` installs nothing. The exported names and signatures are unchanged. `@robota-sdk/agent-file-authority`, `@robota-sdk/agent-node-lock` and `@robota-sdk/agent-process` no longer receive releases. The framework, session, tools, executor and subagent-runner packages depend on `@robota-sdk/agent-os`; the packages that used the file authority or the lock declare `koffi` themselves, so their installs are unchanged.

### Patch Changes

- 44f28ee: `killProcessTree` now ends the whole process tree at once on Windows. Before, it ended only the direct child first, so a shell that exited left the program it started running with the shell's output pipes open, and a caller waiting for the child to close waited forever.
