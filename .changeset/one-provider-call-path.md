---
'@robota-sdk/agent-core': minor
---

Every provider call is made through one function. Added: `callProvider`, `ConversationAgent.sideCall(purpose, request)`, and the types `ISideCallRequest`, `TSideCall`, `IProviderCall`, `IProviderCallScope`, `TProviderCallRoute` and `TProviderChat`. A round, the forced summary and a side call each journal, settle and observe through it, so a side call (a title, advice, a verdict, a summary) is observed once, sourced `{ kind: 'side', purpose }`. A side call answers on the provider it is given, a managed-run provider is refused with `ManagedRunUnavailableError`, and the agent's next run waits for the side calls still pending. Removed: the `callJournaledProvider` export and the `IModelJournalContext` type. The forced summary's committed message keeps only the continuation key of the provider's metadata, as a round's does.
