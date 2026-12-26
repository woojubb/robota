---
'@robota-sdk/agent-local-host': patch
---

A deadline the caller gives now also ends the handshake in `openRegisteredOwnerLink` and `openRegisteredSpawnerLink`, the owner's barrier in `openPreparedOwnerLink`, the whole proof of a workspace daemon and the wait for the exit of a runtime that is stopped. `proveWorkspaceDaemon` and `createWorkspaceDaemonProver` take `deadline` in place of `timeoutMs`. Without a deadline every limit is what it was. What undoes a failed operation, such as ending the runtime a start left behind, says `cleanup` beside the deadline: it has at least its default time, however little is left of the deadline, and until the deadline when that is later. `withinDeadline` is the rule for callers with waits of their own.
