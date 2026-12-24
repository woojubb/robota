---
'@robota-sdk/agent-cli': minor
---

Whether another process has a session open, runs a migration or owns a scratch folder is asked of a lock that process holds, and no longer worked out from its pid and start time. A session, a presence or a scratch folder a killed process left is free at once, also in the next container of the same machine, and one whose process runs is never taken.

`session release` removes a marker whose holder has ended on its own. `--force` also removes one that may be open on another machine, at your terminal and after a yes. A session open in a process on this machine is never released, forced or not: the answer names the process to stop.

A session another process has open is refused as "is open in another process (pid N on HOST)", and one whose marker this machine cannot check as "may be open on another machine (HOST)", with the release command. `secure migrate` lists the processes it cannot check with the host their marker names, and no start time.

Markers, presences and scratch folders an earlier version left read as unknown: a session answers "may be open on another machine" until it is released with `--force`, and a leftover presence or migration marker stands until its folder under `presence/` is removed by hand.
