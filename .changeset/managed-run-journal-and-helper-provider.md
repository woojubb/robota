---
'@robota-sdk/agent-cli': minor
---

A new `helperProvider` setting in `<user-state>/settings.json` names the provider profile that serves a managed session's side requests (session naming, `auto` permission classification) when the main provider runs its own agent loop. It is never guessed from the main provider or the environment, your organization's `allowedProviders` policy applies, safe mode ignores it, and a name that cannot be built stops the start with a message naming the setting. The sessions served by `--serve`, `acp` and `mcp serve` now also keep a durable execution journal beside your session records, so a managed turn that was interrupted is found at the next start and refuses further input instead of repeating work; it is removed with its session, is never written where conversations are sealed or with `--no-session-persistence`, and an ordinary model provider never writes to it.
