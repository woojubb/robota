---
'@robota-sdk/agent-framework': minor
'@robota-sdk/agent-ui-terminal': minor
'@robota-sdk/agent-product': patch
---

A session's provider and its execution value are one type, `TSessionProviderOptions`, at every layer that carries them: `provider` beside an optional `execution` of `{ journals, providerOwnership }`, or a managed provider beside a required `execution` of `{ journals, providerOwnership, helperProvider }`. A managed provider without journals, or a helper beside a model-step provider, no longer compiles.

The per-layer fields `executionJournals`, `helperProvider` and `providerOwnership` are removed from `IInteractiveSessionStandardOptions`, `IInteractiveSessionInjectedOptions`, `ICreateSessionOptions`, `IHeadlessInteractionChannelOptions`, `IRenderOptions` and `ITuiInteractionChannelOptions`; pass them as `execution.journals`, `execution.helperProvider` and `execution.providerOwnership`. `ICreateSessionOptions.journalSource` is replaced by `execution.journals` and `assertJournalWriter`, and `createSession` refuses a managed provider without journals, a helper beside a model-step provider, and journals without the writer proof, each with the reason. The framework exports `sessionProviderOptions` to carry the two fields from one options object to the next by reference.

`assembleProduct` no longer fills in the product's own provider for a standard session whose options name none.
