---
'@robota-sdk/agent-session': minor
'@robota-sdk/agent-framework': minor
'@robota-sdk/agent-roundtable-robota': patch
---

A Session holds its own journal. A managed provider is built with `executionJournal` (the conversation's journal and the proof this process may write it) and a Session without one is refused with the reason; `Session.run` then routes a managed turn itself, refuses behind unfinished executions, seals each execution when the turn settles and offers `refreshUnresolvedExecutions` and `abandonUnresolvedExecutions`. Emptying the conversation retires the saved native position and restoring keeps it, `Session.getExecutionProvider` is the one provider accessor and `runRecoverable` refuses a managed provider.

Removed from `@robota-sdk/agent-session`: `runJournaledTurn`, `abandonUnresolvedExecutions` and `revokeSessionManagedRestart` as functions, `IJournaledSessionRunOptions`, `retireRestartPosition`, `sealRestartPosition`, the `helperProvider` and `permissionClassifierFromHelper` session options, `Session.getProvider`, `Session.getHelperProvider`, `Session.holdUnresolvedExecutions` and `Session.releaseUnresolvedExecutions`, and the `managedRestartHost` and `sealManagedCheckpoint` run options. The framework keeps the helper provider, builds the classifier and the title route from it, and hands the Session its journal.
