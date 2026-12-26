---
'@robota-sdk/agent-cli': minor
---

`--serve` writes `WebSocket listening on ws://127.0.0.1:<port>` to stderr once its WebSocket listener is bound, without the token.

A hosted runtime started with `--serve` prints its address only when its worker serves, and a client that connects then is not dropped. It waits for the line above, so the pinned worker artifact must be a CLI of this version or later. `serve.workerPort` accepts `0`: the worker's system chooses the port.

A host that embeds a hosted runtime can give it a clock with `hostedRuntimeClock`. The option `now` of `HostedRuntimeController` is replaced by `clock`, which carries the timers too. `IE2BTaskWorkerOptions`, `HostedDesktopGateway` and `HostedDesktopWorkerPort` also accept a `clock`.
