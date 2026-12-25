# @robota-sdk/agent-os

Node host primitives for the Robota SDK, one subpath per primitive: rooted file reads and writes that a
path swap cannot redirect, the locks a process holds on files (operation locks, and the markers by which
it owns a name or a folder), and termination of a spawned process together with its descendants. The package has no `@robota-sdk` dependencies and runs
on Node.js 22.12 or later only.

## Install

```bash
npm install @robota-sdk/agent-os
```

There is no root export. Import the subpath of the primitive you use:

| Import path                                   | Primitive                                            | Install alongside |
| --------------------------------------------- | ---------------------------------------------------- | ----------------- |
| `@robota-sdk/agent-os/file-authority`         | Bounded root-relative reads and atomic UTF-8 writes  | `koffi`           |
| `@robota-sdk/agent-os/file-authority/testing` | Test hooks for the file authority's own tests        | `koffi`           |
| `@robota-sdk/agent-os/node-lock`              | Operation locks, ownership markers, process folders  | `koffi`           |
| `@robota-sdk/agent-os/node-lock/testing`      | Markers and folders as another process left them     | `koffi`           |
| `@robota-sdk/agent-os/process`                | `killProcessTree` for a spawned process and its tree | nothing           |

`koffi` is an optional peer dependency, pinned to the exact version the package is qualified with. Only the
`file-authority` and `node-lock` subpaths (and their `testing` subpaths) load it; a project that imports only `process` installs and loads no
native binding.

## file-authority

Opaque, stable, root-relative bounded reads and atomic UTF-8 writes for supported Node.js hosts. The
package retains a native directory authority and resolves each requested path segment relative to
that authority, so a symlink, junction, or pathname replacement cannot redirect an in-progress
operation.

```typescript
import {
  createStableRootedFileReader,
  createStableRootedFileWriter,
} from '@robota-sdk/agent-os/file-authority';

using reader = createStableRootedFileReader('/approved/root');
const bytes = reader.readBytes(['payloads', 'record.json'], 1_048_576);

using writer = createStableRootedFileWriter('/approved/root');
writer.writeUtf8(['output', 'result.json'], '{"complete":true}\n');
```

`readBytes()` accepts validated single path segments and a mandatory byte limit. It returns
`undefined` only for a missing entry; unsafe entries, unsupported hosts, changed files, and exceeded
budgets throw a `StableFileAuthorityError` whose `code` names the refusal. Raw descriptors, Windows
handles, canonical paths, and pathname fallbacks are never exposed. `writeUtf8()` creates missing
parents and atomically commits through the retained root authority. Close either authority with
`close()`, or let `using` dispose it.

The reader also lists and classifies entries without reading them: `listDirectory(segments)` returns
`{ name, kind }` entries, where `kind` is `file`, `directory`, `link` or `other` (an empty list for a
missing directory), and `inspectKind(segments)` returns one such kind, or `undefined` for a missing
entry. The writer returned by `createStableRootedFileWriter` is an `INamedStableRootedFileWriter`:
`assertNamedRoot()` and `writeUtf8WhileNamed()` additionally require that the original root path
still names the retained directory. `assertSameStableRoot`, `assertSameStableRootedWriter` and
`assertSameStablePosixRootDescriptor` throw unless the compared reader, writer or POSIX directory
descriptor holds the same live root object, and `listWindowsRootedDirectory` lists a directory
through a root-relative no-follow handle walk on Windows. The `file-authority/testing` subpath adds the
deterministic seams `createStableRootedFileWriterForTest` and `listWindowsRootedDirectoryForTest`
with their hook types.

The qualified native targets are Linux x64/arm64, macOS x64/arm64, and Windows x64 on Node.js
22.12 or newer. Other targets fail closed with `UNSUPPORTED_BACKEND`.

Within the agent runtime, `agent-framework` uses it for trusted workspace reads, `agent-session` for
session-log payload reads, and `agent-tools` for contained host writes.

## node-lock

What a process holds on a file for as long as it runs. The kernel drops such a lock when the process ends,
however it ends, so nothing has to guess later whether the holder is still there.

### Operation locks

Nonblocking locks for cooperating local processes while a shared operation commits. A guard is held until
release or process exit. Every participant must use the same lock directory and name, and the guard path must
remain in place while the namespace is in use.

```typescript
import { createProcessOperationLock } from '@robota-sdk/agent-os/node-lock';

const locks = createProcessOperationLock('/var/lib/my-app/locks');
const held = locks.tryAcquire('session_a');
if (held === undefined) {
  // another holder owns this name; acquisition never waits
} else {
  try {
    // commit the shared operation
  } finally {
    held.release();
  }
}
```

`createProcessOperationLock(directory)` returns an `IProcessOperationLock`. Its `tryAcquire(name)` returns an
`IProcessOperationLockHandle` whose `release()` is idempotent, or `undefined` while another holder has the name.
The name must be a single path component of up to 128 characters starting with a letter or digit and continuing
with letters, digits, `.`, `_` or `-`; it is held through the file `<name>.guard` in the existing directory.

### Markers

A marker says that a name is owned: a file its owner keeps locked for as long as it owns. **Alive means
locked.** A marker someone holds stands; one nobody holds is free to be taken.

```typescript
import { createProcessMarkers } from '@robota-sdk/agent-os/node-lock';

const markers = createProcessMarkers('/var/lib/my-app/claims');
const claim = markers.acquire('session_a');
if (claim.status === 'held') {
  // claim.holder says who: { owner?: { pid, hostname, ... }, self, liveness }
} else {
  // A write happens only while the marker is still this process's own.
  const written = claim.handle.withGuard(() => 'saved'); // { status: 'ran', value } or { status: 'lost' }
  claim.handle.release();
}
```

| Call                       | Answers                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `acquire(name, options?)`  | `acquired` with a handle, or `held` with the holder. A gone holder's marker is replaced                       |
| `join(name, nonce)`        | `acquired` beside the present holders, `held` when the nonce is not the marker's, `absent`                    |
| `inspect(name)`            | `absent`, or `held` with the holder and whether it is `alive`, `gone` or `unknown`                            |
| `remove(name, { force? })` | `removed`, `absent`, or `held`: a gone holder's marker goes, an unknown one only by force, an alive one never |
| `handle.holds()`           | Whether the marker's path still names the file this handle holds                                              |
| `handle.withGuard(fn)`     | Runs `fn` only while `holds()`                                                                                |
| `handle.release()`         | Lets go; the last holder removes the marker                                                                   |

The markers of a folder are the files `<name>.owner` in it; the folder is created for its owner alone on first
use and must hold nothing else. A name follows the same rule as an operation lock's. The types of what these
calls take and answer are the marker port's, `IProcessMarkers` and the shapes it names: `@robota-sdk/agent-core`
declares and exports them, and this package exports none of them.

A marker's record states which kernel and which filesystem its lock lives on, because a lock is only known to
the kernel that granted it. A marker whose lock is free is therefore `gone` when it names this kernel and
filesystem, or an earlier boot of this machine, and `unknown` otherwise (another machine that shares the
folder, a record nobody can read). An unknown marker stands until `remove(name, { force: true })`.

To hand a name to another process, acquire it with `leaseDigest` (the SHA-256 of a nonce, lowercase hex) and
give that process the nonce: it calls `join(name, nonce)` and holds the same marker, which stands until both
have released it.

`createProcessMarkersInOpenDirectory(descriptor)` keeps markers relative to a directory that is already open,
on Linux.

### Process-owned folders

A folder that must not outlive the process that made it carries its owner's marker inside.

```typescript
import {
  createProcessScopedDirectory,
  sweepStaleProcessScopedDirectories,
} from '@robota-sdk/agent-os/node-lock';

// On start: remove what earlier runs of this program left behind when they were killed.
sweepStaleProcessScopedDirectories('/var/lib/my-app/scratch', 'run-');

const scratch = createProcessScopedDirectory('/var/lib/my-app/scratch', 'run-');
// ... write under scratch.path ...
scratch.remove();
```

`createProcessScopedDirectory(parent, prefix)` makes `<parent>/<prefix><pid>-<random>` for its owner alone and
returns its `path` and `remove()`. `inspectProcessScopedDirectories(parent, prefix)` lists such folders with the
holder of each, and `sweepStaleProcessScopedDirectories(parent, prefix)` removes those whose owner is gone and
returns their names. `PROCESS_OWNER_RECORD_NAME` is the marker's file name inside a folder, for a caller that
lists what else the folder holds.

The `node-lock/testing` subpath leaves markers and folders as another process or machine would, for the tests
of a store or a command that meets one: `leaveProcessMarker` and `leaveProcessScopedDirectory` (nobody holds
them), `holdProcessMarker` and `holdProcessScopedDirectory` (held until `abandon()`, which ends the hold as a
killed process does).

The supported platforms are Linux, macOS and Windows; any other platform throws. None of this fences older
implementations or a program that replaces or removes the files, and behavior on a network filesystem is not
qualified.

## process

`killProcessTree` terminates a spawned process **and its descendants** with a SIGTERM → grace → SIGKILL
escalation, and resolves only once the process has actually exited.

Every package that spawns a child process needs the same thing when a run is cancelled or times out: kill the
process _and everything it spawned_, escalate if it ignores SIGTERM, and know when it is truly gone. Rolled by
hand, that logic drifts — one site forgets the SIGKILL escalation, another kills only the direct child
(leaving grandchildren orphaned), a third rejects synchronously before the process has exited. This subpath is
the single source of truth so those bugs are fixed once.

```ts
import { spawn } from 'node:child_process';
import { killProcessTree } from '@robota-sdk/agent-os/process';

// Spawn detached on POSIX so the child becomes a process-group leader (grandchildren die with it).
const child = spawn('sh', ['-c', 'long-running-thing'], { detached: process.platform !== 'win32' });

// Later — on cancel/timeout:
await killProcessTree(child, { processGroup: true });
// resolves once the whole tree has exited; safe to clean up temp dirs after this.
```

For a forked worker that speaks IPC, send a graceful cancel first via `preKill`:

<!-- doc-example-skip: illustrative snippet — sendWorkerMessage is the consumer's own IPC helper, not exported here -->

```ts
await killProcessTree(child, {
  preKill: () => sendWorkerMessage(child, { type: 'cancel' }),
});
```

| Export                  | Description                                                                             |
| ----------------------- | --------------------------------------------------------------------------------------- |
| `killProcessTree`       | Terminate a `ChildProcess` and its group: SIGTERM → grace → SIGKILL, settling on `exit` |
| `DEFAULT_KILL_GRACE_MS` | Shared grace window in ms (2000) between the initial signal and the forced SIGKILL      |
| `IKillProcessOptions`   | `{ graceMs?, signal?, processGroup?, preKill? }`                                        |

Windows has no graceful signal: the whole tree is ended at once with `taskkill /T /F`, and again if the process outlives the grace window. The promise waits for the whole tree there too.

See [`docs/SPEC.md`](./docs/SPEC.md) for the contracts and security boundaries.

## License

This package is dual-licensed under the [GNU AGPL-3.0](../../LICENSE) or a [commercial license](../../COMMERCIAL.md). See [LICENSING.md](../../LICENSING.md).
