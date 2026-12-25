---
'@robota-sdk/agent-os': minor
---

`@robota-sdk/agent-os/node-lock` keeps ownership markers: a marker is a file its owner keeps locked for as long as it owns, so whether the owner still runs is asked of the kernel and no longer inferred from a process id, a start time or a namespace. A process that crashed in a container is recognised as gone by the next container of the same machine, and a live one in another container is never displaced.

`createProcessMarkers(directory)`, and `createProcessMarkersInOpenDirectory(descriptor)` on Linux, give `acquire`, `join`, `inspect` and `remove`; the types of what those take and answer are the marker port's, which `@robota-sdk/agent-core` alone exports. `createProcessScopedDirectory`, `inspectProcessScopedDirectories` and `sweepStaleProcessScopedDirectories` keep folders a process owns through such a marker; `createProcessScopedDirectory` returns the folder's `path` and `remove()`. These replace what `@robota-sdk/agent-core/node` exported. `@robota-sdk/agent-os/node-lock/testing` leaves markers and folders as another process or machine would, for tests.

A marker or a process-owned folder written by an earlier version reads as unknown: it stands until it is removed by hand or by force.

The operation lock opens its file close-on-exec explicitly, as the markers do, so a process started while the lock is held never keeps it, under Bun as under Node.
