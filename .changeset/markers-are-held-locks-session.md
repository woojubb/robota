---
'@robota-sdk/agent-session': minor
---

A session's writer marker is a file its writer keeps locked, so whether that writer still runs is asked of the kernel. A session whose process was killed opens again at once, in the next container of the same machine too, and a writer that runs is never displaced: a forced release of its marker is refused while it runs on this machine. The folder of a tool-result spill store is owned the same way.

Lending a session to another process no longer hands the marker over. The lender holds it, the process given the nonce claims the id by holding the same marker, and the marker stands until both have let go; `ISessionLease.end()` lets the lender's hold go and no longer takes the id from a borrower that still runs. A claim under a lease that has ended is refused as `released`.

A refusal says a holder that is alive "is open in another process (pid N on HOST)" and one that cannot be checked "may be open on another machine (HOST)", and names the release command only for the second. `ISessionWriterHolder` loses `startTime`, and its `liveness` is `alive` or `unknown`: a marker nobody holds is taken, never refused. A refusal of a lent id no longer names the borrower's pid. The third argument of `SessionClaimedError` takes `ownPid` instead of `ownProcess`.

`@robota-sdk/agent-session/node` passes on from `@robota-sdk/agent-os/node-lock`, beside `createProcessOperationLock`: `createProcessMarkers`, `createProcessMarkersInOpenDirectory`, `ProcessMarkerError`, `PROCESS_MARKER_SUFFIX`, `createProcessScopedDirectory`, `inspectProcessScopedDirectories`, `sweepStaleProcessScopedDirectories`, `PROCESS_OWNER_RECORD_NAME` and their types. `StoredSessionRecords` takes markers of the new port shape and no operation lock.

A writer marker or a spill folder an earlier version left reads as unknown: the session answers "may be open on another machine" until the marker is released by force, and the folder stays until it is removed by hand. No `.guard` file is kept beside a marker any more.
