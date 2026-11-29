---
'@robota-sdk/agent-cli': minor
---

`startCli({ providerDefinitions })` and `startCliEntry` accept definitions whose provider runs its own agent loop (a managed run), and the sessions served by `--serve`, `acp` and `mcp serve` run its turns through the durable execution journal. Such a session leaves out the commands that start subagents (`/agent`, `/fork`, `/schedule`, `/monitor`, `/loop`) and says so on startup, and starts without an effort setting unless you chose one. Print mode and the terminal UI refuse a managed provider at startup, naming the served surfaces; a model fallback chain configured for it stops the start; and a subagent, workflow, advisor or eval run refuses to build one, with the reason, instead of failing later. The package's source entry can now be imported by another source entry under the `product-source` condition.
