---
'@robota-sdk/agent-core': minor
'@robota-sdk/agent-session': patch
'@robota-sdk/agent-framework': patch
---

A managed run is bounded like a model call. The configured provider timeout is the run's idle bound: the host restarts it on a new `activity` event, a usage report or a reasoning delta, and stands it still while a tool batch or approval is in the host's hands. A run still pending `stopWithinMs` after the host's abort is ended as a failure and its port is closed. A configured provider timeout now reaches a managed session instead of being dropped.
