---
'@robota-sdk/agent-cli': patch
---

Print mode and the interactive terminal run a managed-run provider like `--serve`, `acp` and `mcp serve` do: each composes the execution journal and the configured helper provider and hands them to its session, instead of refusing the provider at startup.
